// Exercises plan tier scales, auto-detection priority, and capacity normalization math.
import { describe, expect, test } from "vitest";
import {
  ANTIGRAVITY_PLAN_TIERS,
  CLAUDE_PLAN_TIERS,
  CODEX_PLAN_TIERS,
  detectActualPlanTier,
  isComparisonScale,
  normalizeWeeklyCapacity,
  resolveTargetMultiplier,
} from "./plan-tiers.js";

describe("plan-tiers", () => {
  describe("tier catalogs and scale resolution", () => {
    test("exposes standard plan tier catalogs for all 3 providers", () => {
      expect(CLAUDE_PLAN_TIERS.map((t) => t.multiplier)).toEqual([1, 5, 10, 20]);
      expect(CODEX_PLAN_TIERS.map((t) => t.multiplier)).toEqual([1, 10, 20, 45]);
      expect(ANTIGRAVITY_PLAN_TIERS.map((t) => t.multiplier)).toEqual([1, 5, 20]);
    });

    test("validates comparison scales and resolves target multipliers", () => {
      expect(isComparisonScale("actual")).toBe(true);
      expect(isComparisonScale("1x")).toBe(true);
      expect(isComparisonScale("5x")).toBe(true);
      expect(isComparisonScale("10x")).toBe(true);
      expect(isComparisonScale("20x")).toBe(true);
      expect(isComparisonScale("100x")).toBe(false);
      expect(isComparisonScale(null)).toBe(false);

      expect(resolveTargetMultiplier("actual")).toBeNull();
      expect(resolveTargetMultiplier(null)).toBeNull();
      expect(resolveTargetMultiplier(undefined)).toBeNull();
      expect(resolveTargetMultiplier("1x")).toBe(1);
      expect(resolveTargetMultiplier("5x")).toBe(5);
      expect(resolveTargetMultiplier("10x")).toBe(10);
      expect(resolveTargetMultiplier("20x")).toBe(20);
      expect(resolveTargetMultiplier(15)).toBe(15);
      expect(resolveTargetMultiplier(-1)).toBeNull();
    });
  });

  describe("detectActualPlanTier", () => {
    test("detects explicit user override object and string", () => {
      const claudeOverrideObj = detectActualPlanTier("claude", {
        override: {
          id: "custom-claude",
          label: "Claude Enterprise Custom",
          multiplier: 15,
          monthlyUsd: 300,
          source: "team-policy",
        },
      });
      expect(claudeOverrideObj).toEqual({
        id: "custom-claude",
        label: "Claude Enterprise Custom",
        multiplier: 15,
        monthlyUsd: 300,
        source: "team-policy",
      });

      const codexOverrideStr = detectActualPlanTier("codex", { override: "plus" });
      expect(codexOverrideStr).toEqual({
        id: "codex-plus",
        label: "ChatGPT Plus (1x)",
        multiplier: 1,
        monthlyUsd: 20,
        source: "user-override",
      });

      const antiOverrideNum = detectActualPlanTier("antigravity", { override: "5x" });
      expect(antiOverrideNum).toEqual({
        id: "antigravity-5x",
        label: "Antigravity 5x",
        multiplier: 5,
        monthlyUsd: 100,
        source: "user-override",
      });
    });

    test("detects user config overrides and account configuration", () => {
      const claudeConfig = detectActualPlanTier("claude", {
        configOverrides: { claude: "max 5x" },
      });
      expect(claudeConfig).toEqual({
        id: "claude-max-5x",
        label: "Claude Max 5x",
        multiplier: 5,
        monthlyUsd: 100,
        source: "config",
      });

      const codexAccount = detectActualPlanTier("codex", {
        accountConfig: { planType: "chatgpt-plus", monthlyPriceUsd: 20 },
      });
      expect(codexAccount).toEqual({
        id: "codex-plus",
        label: "ChatGPT Plus (1x)",
        multiplier: 1,
        monthlyUsd: 20,
        source: "config",
      });
    });

    test("detects from local session / client metadata", () => {
      const claudeMeta = detectActualPlanTier("claude", {
        localMetadata: { rateLimitTier: "tier_2" },
      });
      expect(claudeMeta).toEqual({
        id: "claude-max-5x",
        label: "Claude Max 5x",
        multiplier: 5,
        monthlyUsd: 100,
        source: "local-metadata",
      });

      const codexMeta = detectActualPlanTier("codex", {
        localMetadata: { planType: "pro" },
      });
      expect(codexMeta).toEqual({
        id: "codex-pro",
        label: "ChatGPT Pro (10x)",
        multiplier: 10,
        monthlyUsd: 200,
        source: "local-metadata",
      });
    });

    test("detects from ai-insights snapshot", () => {
      const antiInsights = detectActualPlanTier("antigravity", {
        insights: {
          researchedAt: "2026-11-28",
          diagnosis: "test",
          recommendations: [],
          estimates: [],
          tiers: [
            {
              provider: "antigravity",
              name: "Google AI Ultra (20x)",
              monthlyUsd: 250,
              terms: "20x quota pool",
              sourceUrl: "https://example.com",
            },
          ],
          prices: [],
        },
      });
      expect(antiInsights).toEqual({
        id: "antigravity-ultra",
        label: "Google AI Ultra (20x)",
        multiplier: 20,
        monthlyUsd: 250,
        source: "ai-insights",
      });
    });

    test("falls back cleanly to catalog defaults when no metadata is supplied", () => {
      const codexDefault = detectActualPlanTier("codex");
      expect(codexDefault).toEqual({
        id: "codex-pro",
        label: "ChatGPT Pro (10x)",
        multiplier: 10,
        monthlyUsd: 200,
        source: "catalog-default",
      });

      const claudeDefault = detectActualPlanTier("claude");
      expect(claudeDefault).toEqual({
        id: "claude-max-20x",
        label: "Claude Max 20x",
        multiplier: 20,
        monthlyUsd: 200,
        source: "catalog-default",
      });

      const antiDefault = detectActualPlanTier("antigravity");
      expect(antiDefault).toEqual({
        id: "antigravity-ultra",
        label: "Google AI Ultra (20x)",
        multiplier: 20,
        monthlyUsd: 250,
        source: "catalog-default",
      });
    });
  });

  describe("normalizeWeeklyCapacity math & metadata", () => {
    const sampleCapacity = {
      freshInput: 1_000_000,
      output: 200_000,
      tierSAOutput: 150_000,
      solEqOutput: 300_000,
      cacheRead: 5_000_000,
    };

    test("keeps native values when targetMultiplier is null (actual scale)", () => {
      const norm = normalizeWeeklyCapacity(sampleCapacity, 20, null);
      expect(norm.isExtrapolated).toBe(false);
      expect(norm.scaleFactor).toBe(1);
      expect(norm.annotation).toBe("Native 20x");
      expect(norm.freshInput).toBe(1_000_000);
      expect(norm.output).toBe(200_000);
      expect(norm.tierSAOutput).toBe(150_000);
      expect(norm.solEqOutput).toBe(300_000);
      expect(norm.cacheRead).toBe(5_000_000);
    });

    test("keeps native values when targetMultiplier matches actualMultiplier", () => {
      const norm = normalizeWeeklyCapacity(sampleCapacity, 10, 10);
      expect(norm.isExtrapolated).toBe(false);
      expect(norm.scaleFactor).toBe(1);
      expect(norm.annotation).toBe("Native 10x");
      expect(norm.freshInput).toBe(1_000_000);
    });

    test("downscales capacity proportionally when targetMultiplier < actualMultiplier", () => {
      // 20x plan scaled to 1x Base
      const norm = normalizeWeeklyCapacity(sampleCapacity, 20, 1);
      expect(norm.isExtrapolated).toBe(true);
      expect(norm.scaleFactor).toBe(0.05);
      expect(norm.annotation).toBe("Scaled 20x → 1x");
      expect(norm.freshInput).toBe(50_000);
      expect(norm.output).toBe(10_000);
      expect(norm.tierSAOutput).toBe(7_500);
      expect(norm.solEqOutput).toBe(15_000);
      expect(norm.cacheRead).toBe(250_000);
    });

    test("upscales capacity proportionally when targetMultiplier > actualMultiplier", () => {
      // 5x plan extrapolated to 20x target
      const norm = normalizeWeeklyCapacity(sampleCapacity, 5, 20);
      expect(norm.isExtrapolated).toBe(true);
      expect(norm.scaleFactor).toBe(4);
      expect(norm.annotation).toBe("Extrapolated from 5x → 20x");
      expect(norm.freshInput).toBe(4_000_000);
      expect(norm.output).toBe(800_000);
      expect(norm.tierSAOutput).toBe(600_000);
      expect(norm.solEqOutput).toBe(1_200_000);
      expect(norm.cacheRead).toBe(20_000_000);
    });
  });
});
