// Defines plan tier scales, auto-detection from metadata/insights/config, and capacity normalization math.
import type { DurabilityProvider } from "./durability.js";
import type { DurabilityInsights } from "./durability-insights.js";

export interface ActualPlanTier {
  id: string;
  label: string;
  multiplier: number;
  monthlyUsd: number | null;
  source: string;
}

export interface ProviderPlanTierDefinition {
  id: string;
  provider: DurabilityProvider;
  label: string;
  multiplier: number;
  monthlyUsd: number | null;
  aliases: readonly string[];
}

export const CLAUDE_PLAN_TIERS: readonly ProviderPlanTierDefinition[] = [
  {
    id: "claude-pro",
    provider: "claude",
    label: "Claude Pro (1x)",
    multiplier: 1,
    monthlyUsd: 20,
    aliases: ["pro", "1x", "tier_1", "tier-1", "pro $20", "claude pro"],
  },
  {
    id: "claude-max-5x",
    provider: "claude",
    label: "Claude Max 5x",
    multiplier: 5,
    monthlyUsd: 100,
    aliases: ["max 5x", "5x", "max_5x", "max-5x", "tier_2", "tier-2", "max 5x $100", "claude max 5x"],
  },
  {
    id: "claude-10x",
    provider: "claude",
    label: "Claude 10x",
    multiplier: 10,
    monthlyUsd: 200,
    aliases: ["10x", "team", "ultra 10x", "claude ultra", "10x pro", "claude 10x"],
  },
  {
    id: "claude-max-20x",
    provider: "claude",
    label: "Claude Max 20x",
    multiplier: 20,
    monthlyUsd: 200,
    aliases: ["max 20x", "20x", "max_20x", "max-20x", "max 20x $200", "ultra", "claude max 20x"],
  },
] as const;

export const CODEX_PLAN_TIERS: readonly ProviderPlanTierDefinition[] = [
  {
    id: "codex-plus",
    provider: "codex",
    label: "ChatGPT Plus (1x)",
    multiplier: 1,
    monthlyUsd: 20,
    aliases: ["plus", "1x", "chatgpt plus", "plus $20", "codex plus"],
  },
  {
    id: "codex-pro",
    provider: "codex",
    label: "ChatGPT Pro (10x)",
    multiplier: 10,
    monthlyUsd: 200,
    aliases: ["pro", "10x", "chatgpt pro", "pro 200", "chatgpt pro 200", "pro $200", "codex pro"],
  },
  {
    id: "codex-20x",
    provider: "codex",
    label: "Codex 20x",
    multiplier: 20,
    monthlyUsd: 400,
    aliases: ["20x", "codex 20x", "max 20x"],
  },
  {
    id: "codex-45x",
    provider: "codex",
    label: "Codex 45x",
    multiplier: 45,
    monthlyUsd: 900,
    aliases: ["45x", "codex 45x", "team enterprise", "enterprise", "codex enterprise"],
  },
] as const;

export const ANTIGRAVITY_PLAN_TIERS: readonly ProviderPlanTierDefinition[] = [
  {
    id: "antigravity-base",
    provider: "antigravity",
    label: "Antigravity Pro (1x)",
    multiplier: 1,
    monthlyUsd: 20,
    aliases: ["base", "1x", "pro", "standard", "$20", "antigravity pro", "google ai pro"],
  },
  {
    id: "antigravity-5x",
    provider: "antigravity",
    label: "Antigravity 5x",
    multiplier: 5,
    monthlyUsd: 100,
    aliases: ["5x", "antigravity 5x", "$100", "google ai 5x"],
  },
  {
    id: "antigravity-ultra",
    provider: "antigravity",
    label: "Google AI Ultra (20x)",
    multiplier: 20,
    monthlyUsd: 250,
    aliases: [
      "ultra",
      "20x",
      "ai ultra",
      "google ai ultra",
      "google ai ultra (20x)",
      "ai ultra (20x)",
      "antigravity ultra",
    ],
  },
] as const;

export const PROVIDER_PLAN_TIERS: Record<DurabilityProvider, readonly ProviderPlanTierDefinition[]> = {
  claude: CLAUDE_PLAN_TIERS,
  codex: CODEX_PLAN_TIERS,
  antigravity: ANTIGRAVITY_PLAN_TIERS,
};

export const COMPARISON_SCALES = ["actual", "1x", "5x", "10x", "20x"] as const;
export type ComparisonScale = (typeof COMPARISON_SCALES)[number];

export const COMPARISON_SCALE_LABELS: Record<ComparisonScale, string> = {
  actual: "Actual (Subscribed)",
  "1x": "1x Base ($20 eq)",
  "5x": "5x ($100 eq)",
  "10x": "10x ($200 eq)",
  "20x": "20x ($200 eq)",
};

export const COMPARISON_SCALE_MULTIPLIERS: Record<ComparisonScale, number | null> = {
  actual: null,
  "1x": 1,
  "5x": 5,
  "10x": 10,
  "20x": 20,
};

export function isComparisonScale(value: unknown): value is ComparisonScale {
  return typeof value === "string" && COMPARISON_SCALES.includes(value as ComparisonScale);
}

export function resolveTargetMultiplier(scale: ComparisonScale | number | null | undefined): number | null {
  if (scale === null || scale === undefined || scale === "actual") return null;
  if (typeof scale === "number") return Number.isFinite(scale) && scale > 0 ? scale : null;
  return COMPARISON_SCALE_MULTIPLIERS[scale] ?? null;
}

function matchTierByString(
  provider: DurabilityProvider,
  query: string,
): ProviderPlanTierDefinition | null {
  const normalized = query.trim().toLowerCase();
  const tiers = PROVIDER_PLAN_TIERS[provider] ?? [];

  // Match exact ID
  const byId = tiers.find((t) => t.id.toLowerCase() === normalized);
  if (byId) return byId;

  // Match multiplier string like "10x", "1x", "20x", "5x", "45x"
  const multMatch = /^(\d+)x?$/.exec(normalized);
  if (multMatch) {
    const mult = Number(multMatch[1]);
    const byMult = tiers.find((t) => t.multiplier === mult);
    if (byMult) return byMult;
  }

  // Match aliases
  const byAlias = tiers.find(
    (t) =>
      t.aliases.some((a) => a === normalized || normalized.includes(a)) ||
      t.label.toLowerCase() === normalized ||
      normalized.includes(t.label.toLowerCase()),
  );
  if (byAlias) return byAlias;

  return null;
}

export interface PlanTierDetectionOptions {
  override?: string | number | Partial<ActualPlanTier> | null;
  configOverrides?: Record<string, string | number | null> | null;
  insights?: DurabilityInsights | null;
  localMetadata?: {
    rateLimitTier?: string | null;
    planType?: string | null;
    serviceTier?: string | null;
    monthlyPriceUsd?: number | null;
  } | null;
  accountConfig?: {
    label?: string;
    monthlyPriceUsd?: number;
    planType?: string;
    planTier?: string | number;
  } | null;
}

/**
 * Detects the actual plan tier for a provider based on (in priority order):
 * 1. Explicit user override
 * 2. User config overrides / account configurations
 * 3. Local session / keychain / client metadata (Claude rateLimitTier, Codex planType, Antigravity tier)
 * 4. ai-insights.json tier snapshot
 * 5. Provider catalog defaults
 */
export function detectActualPlanTier(
  provider: DurabilityProvider,
  options?: PlanTierDetectionOptions,
): ActualPlanTier {
  const tiers = PROVIDER_PLAN_TIERS[provider] ?? [];

  // 1. Explicit user override
  if (options?.override !== undefined && options.override !== null) {
    if (typeof options.override === "object" && "multiplier" in options.override) {
      const mult = Number(options.override.multiplier);
      if (Number.isFinite(mult) && mult > 0) {
        return {
          id: options.override.id ?? `${provider}-${mult}x`,
          label: options.override.label ?? `${provider.toUpperCase()} (${mult}x)`,
          multiplier: mult,
          monthlyUsd: options.override.monthlyUsd ?? null,
          source: options.override.source ?? "user-override",
        };
      }
    }
    const overrideStr = String(options.override);
    const matched = matchTierByString(provider, overrideStr);
    if (matched) {
      return {
        id: matched.id,
        label: matched.label,
        multiplier: matched.multiplier,
        monthlyUsd: matched.monthlyUsd,
        source: "user-override",
      };
    }
    const multNum = Number(overrideStr.replace(/x$/i, ""));
    if (Number.isFinite(multNum) && multNum > 0) {
      return {
        id: `${provider}-${multNum}x`,
        label: `${provider} ${multNum}x`,
        multiplier: multNum,
        monthlyUsd: null,
        source: "user-override",
      };
    }
  }

  // 2. Config overrides
  const configVal = options?.configOverrides?.[provider];
  if (configVal !== undefined && configVal !== null) {
    const configStr = String(configVal);
    const matched = matchTierByString(provider, configStr);
    if (matched) {
      return {
        id: matched.id,
        label: matched.label,
        multiplier: matched.multiplier,
        monthlyUsd: matched.monthlyUsd,
        source: "config",
      };
    }
    const multNum = Number(configStr.replace(/x$/i, ""));
    if (Number.isFinite(multNum) && multNum > 0) {
      return {
        id: `${provider}-${multNum}x`,
        label: `${provider} ${multNum}x`,
        multiplier: multNum,
        monthlyUsd: null,
        source: "config",
      };
    }
  }

  // Check account config
  if (options?.accountConfig) {
    const { label, planTier, planType, monthlyPriceUsd } = options.accountConfig;
    const candidate = planTier ?? planType ?? label;
    if (candidate) {
      const matched = matchTierByString(provider, String(candidate));
      if (matched) {
        return {
          id: matched.id,
          label: matched.label,
          multiplier: matched.multiplier,
          monthlyUsd: monthlyPriceUsd ?? matched.monthlyUsd,
          source: "config",
        };
      }
    }
    if (typeof monthlyPriceUsd === "number" && monthlyPriceUsd > 0) {
      const byPrice = tiers.find((t) => t.monthlyUsd === monthlyPriceUsd);
      if (byPrice) {
        return {
          id: byPrice.id,
          label: byPrice.label,
          multiplier: byPrice.multiplier,
          monthlyUsd: monthlyPriceUsd,
          source: "config",
        };
      }
    }
  }

  // 3. Local metadata
  const local = options?.localMetadata;
  if (local) {
    const candidates = [
      local.rateLimitTier,
      local.planType,
      local.serviceTier,
    ].filter((val): val is string => typeof val === "string" && val.trim().length > 0);

    for (const text of candidates) {
      const matched = matchTierByString(provider, text);
      if (matched) {
        return {
          id: matched.id,
          label: matched.label,
          multiplier: matched.multiplier,
          monthlyUsd: local.monthlyPriceUsd ?? matched.monthlyUsd,
          source: "local-metadata",
        };
      }
    }

    if (typeof local.monthlyPriceUsd === "number" && local.monthlyPriceUsd > 0) {
      const byPrice = tiers.find((t) => t.monthlyUsd === local.monthlyPriceUsd);
      if (byPrice) {
        return {
          id: byPrice.id,
          label: byPrice.label,
          multiplier: byPrice.multiplier,
          monthlyUsd: local.monthlyPriceUsd,
          source: "local-metadata",
        };
      }
    }
  }

  // 4. ai-insights.json
  if (options?.insights?.tiers) {
    const matchedTier = options.insights.tiers.find(
      (t) =>
        t.provider.toLowerCase() === provider ||
        t.name.toLowerCase().includes(provider) ||
        (provider === "codex" && t.name.toLowerCase().includes("chatgpt")) ||
        (provider === "antigravity" && t.name.toLowerCase().includes("google ai")),
    );
    if (matchedTier) {
      const matched = matchTierByString(provider, matchedTier.name);
      if (matched) {
        return {
          id: matched.id,
          label: matched.label,
          multiplier: matched.multiplier,
          monthlyUsd: matchedTier.monthlyUsd ?? matched.monthlyUsd,
          source: "ai-insights",
        };
      }
      if (typeof matchedTier.monthlyUsd === "number") {
        const byPrice = tiers.find((t) => t.monthlyUsd === matchedTier.monthlyUsd);
        if (byPrice) {
          return {
            id: byPrice.id,
            label: byPrice.label,
            multiplier: byPrice.multiplier,
            monthlyUsd: matchedTier.monthlyUsd,
            source: "ai-insights",
          };
        }
      }
    }
  }

  // 5. Provider catalog default
  const defaultTier =
    provider === "codex"
      ? CODEX_PLAN_TIERS[1]! // ChatGPT Pro (10x, $200)
      : provider === "claude"
        ? CLAUDE_PLAN_TIERS[3]! // Claude Max 20x (20x, $200)
        : ANTIGRAVITY_PLAN_TIERS[2]!; // Google AI Ultra (20x, $250)

  return {
    id: defaultTier.id,
    label: defaultTier.label,
    multiplier: defaultTier.multiplier,
    monthlyUsd: defaultTier.monthlyUsd,
    source: "catalog-default",
  };
}

export interface NormalizedWeeklyCapacity {
  freshInput: number;
  output: number;
  tierSAOutput: number;
  solEqOutput: number;
  cacheRead?: number;
  actualMultiplier: number;
  targetMultiplier: number | null;
  scaleFactor: number;
  isExtrapolated: boolean;
  annotation: string;
}

/**
 * Normalizes projected weekly capacity metrics by targetMultiplier / actualMultiplier.
 * When targetMultiplier is null (e.g. scale is "actual"), scaleFactor is 1 and values are native.
 */
export function normalizeWeeklyCapacity(
  capacity: {
    freshInput: number;
    output: number;
    tierSAOutput: number;
    solEqOutput: number;
    cacheRead?: number;
  },
  actualMultiplier: number,
  targetMultiplier: number | null,
): NormalizedWeeklyCapacity {
  const safeActual = actualMultiplier > 0 ? actualMultiplier : 1;
  const factor = targetMultiplier !== null ? targetMultiplier / safeActual : 1;
  const isExtrapolated = targetMultiplier !== null && targetMultiplier !== safeActual;

  const annotation = !isExtrapolated
    ? `Native ${safeActual}x`
    : safeActual > targetMultiplier
      ? `Scaled ${safeActual}x → ${targetMultiplier}x`
      : `Extrapolated from ${safeActual}x → ${targetMultiplier}x`;

  return {
    freshInput: capacity.freshInput * factor,
    output: capacity.output * factor,
    tierSAOutput: capacity.tierSAOutput * factor,
    solEqOutput: capacity.solEqOutput * factor,
    ...(capacity.cacheRead !== undefined ? { cacheRead: capacity.cacheRead * factor } : {}),
    actualMultiplier: safeActual,
    targetMultiplier,
    scaleFactor: factor,
    isExtrapolated,
    annotation,
  };
}
