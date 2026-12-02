import type { BillingModel, QuotaSnapshot, WindowCadence, WindowScope } from "./types.js";

export type ProviderCategory = "coding_agent" | "llm_api" | "aggregator" | "custom";

export interface ProviderCatalogEntry {
  id: string;
  name: string;
  shortName: string;
  category: ProviderCategory;
  billingModel: BillingModel;
  source: string;
  defaultPlan: string;
  monthlyPriceUsd?: number;
  brandColorDark?: string;
  brandColorLight?: string;
  envKeys: readonly string[];
  defaultEndpoint?: string;
  docUrl?: string;
  consoleUrl?: string;
  howToGet?: string;
  description: string;
}

export const SERIES_BRAND_COLORS_DARK = [
  "#D97757",
  "#8E9BFF",
  "#3CCFB4",
  "#5CC8FF",
  "#E5B454",
  "#C9CEDA",
  "#E87BA8",
  "#9BD35A",
] as const;

export const SERIES_BRAND_COLORS_LIGHT = [
  "#C4623F",
  "#5B6BE8",
  "#0B8A74",
  "#0E8EA6",
  "#A87300",
  "#5B6270",
  "#B84776",
  "#4F8A1E",
] as const;

export const PROVIDER_CATALOG: readonly ProviderCatalogEntry[] = [
  {
    id: "codex",
    name: "OpenAI Codex",
    shortName: "Codex",
    category: "coding_agent",
    billingModel: "subscription",
    source: "codex-app-server",
    defaultPlan: "Pro",
    monthlyPriceUsd: 200,
    brandColorDark: "#8E9BFF",
    brandColorLight: "#5B6BE8",
    envKeys: ["OPENAI_API_KEY"],
    docUrl: "https://platform.openai.com",
    consoleUrl: "https://platform.openai.com/api-keys",
    howToGet: "本地运行 codex 会话，或在 OpenAI 控制台创建 API Key",
    description: "OpenAI Codex subscription rate limits via local app-server JSON-RPC.",
  },
  {
    id: "claude",
    name: "Claude Code",
    shortName: "Claude",
    category: "coding_agent",
    billingModel: "subscription",
    source: "claude-oauth-usage",
    defaultPlan: "Max 20x",
    monthlyPriceUsd: 200,
    brandColorDark: "#D97757",
    brandColorLight: "#C4623F",
    envKeys: ["ANTHROPIC_API_KEY", "CLAUDE_CODE_TOKEN"],
    docUrl: "https://anthropic.com",
    consoleUrl: "https://console.anthropic.com/",
    howToGet: "本地运行 claude 命令行登录，或在 Anthropic 控制台获取 Key",
    description: "Anthropic Claude Code weekly and 5-hour rolling session quotas.",
  },
  {
    id: "antigravity",
    name: "Google Antigravity",
    shortName: "Antigravity",
    category: "coding_agent",
    billingModel: "subscription",
    source: "agy-cli-probe",
    defaultPlan: "Ultra",
    monthlyPriceUsd: 250,
    brandColorDark: "#3CCFB4",
    brandColorLight: "#0B8A74",
    envKeys: ["GEMINI_API_KEY"],
    docUrl: "https://ai.google.dev",
    consoleUrl: "https://aistudio.google.com/",
    howToGet: "本地 agy CLI 会话，或在 Google AI Studio 获取 API Key",
    description: "Google Antigravity and Gemini CLI quota telemetry.",
  },
  {
    id: "opencodego",
    name: "OpenCode Go",
    shortName: "OpenCode Go",
    category: "coding_agent",
    billingModel: "subscription",
    source: "opencode-go-api",
    defaultPlan: "Go Plan",
    monthlyPriceUsd: 20,
    brandColorDark: "#4FD6B8",
    brandColorLight: "#0F9F86",
    envKeys: ["OPENCODE_API_KEY"],
    defaultEndpoint: "https://opencode.ai/zen/go/v1/usage",
    docUrl: "https://opencode.ai",
    consoleUrl: "https://opencode.ai",
    howToGet: "访问 OpenCode 控制台 -> Account -> API Key 复制填入",
    description: "OpenCode Go rolling, weekly, and monthly subscription limits.",
  },
  {
    id: "openrouter",
    name: "OpenRouter",
    shortName: "OpenRouter",
    category: "aggregator",
    billingModel: "hybrid",
    source: "openrouter-api",
    defaultPlan: "Prepaid Credit",
    brandColorDark: "#9BD35A",
    brandColorLight: "#4F8A1E",
    envKeys: ["OPEN_ROUTER_API_KEY", "OPENROUTER_API_KEY"],
    defaultEndpoint: "https://openrouter.ai/api/v1/auth/key",
    docUrl: "https://openrouter.ai/docs",
    consoleUrl: "https://openrouter.ai/keys",
    howToGet: "访问 OpenRouter.ai -> Keys -> 点击 Create Key 复制填入",
    description: "OpenRouter unified prepaid credit balance, usage limits, and daily caps.",
  },
  {
    id: "deepseek",
    name: "DeepSeek",
    shortName: "DeepSeek",
    category: "llm_api",
    billingModel: "balance",
    source: "deepseek-user-balance",
    defaultPlan: "Prepaid Wallet",
    brandColorDark: "#5CC8FF",
    brandColorLight: "#0E8EA6",
    envKeys: ["DEEPSEEK_API_KEY"],
    defaultEndpoint: "https://api.deepseek.com/user/balance",
    docUrl: "https://platform.deepseek.com",
    consoleUrl: "https://platform.deepseek.com/api_keys",
    howToGet: "访问 DeepSeek 开放平台 -> 左侧 API Keys -> 创建并复制填入",
    description: "DeepSeek USD & CNY cash balance and granted credits.",
  },
  {
    id: "mimo",
    name: "Xiaomi MiMo",
    shortName: "MiMo",
    category: "llm_api",
    billingModel: "subscription",
    source: "xiaomi-token-plan",
    defaultPlan: "Token Plan",
    monthlyPriceUsd: 14,
    brandColorDark: "#E5B454",
    brandColorLight: "#A87300",
    envKeys: ["MIMO_API_KEY"],
    defaultEndpoint: "https://token-plan-cn.xiaomimimo.com/v1",
    docUrl: "https://platform.xiaomimimo.com",
    consoleUrl: "https://platform.xiaomimimo.com",
    howToGet: "访问 小米 MiMo 平台 -> Token Plan / API 管理页面获取",
    description: "Xiaomi MiMo token quotas, monthly plan limits, and credit balances.",
  },
  {
    id: "kimi",
    name: "Moonshot Kimi",
    shortName: "Kimi",
    category: "llm_api",
    billingModel: "balance",
    source: "moonshot-balance",
    defaultPlan: "Prepaid Balance",
    brandColorDark: "#B18CFF",
    brandColorLight: "#7A4DE0",
    envKeys: ["MOONSHOT_API_KEY", "KIMI_API_KEY"],
    defaultEndpoint: "https://api.moonshot.cn/v1/users/me/balance",
    docUrl: "https://platform.moonshot.cn",
    consoleUrl: "https://platform.moonshot.cn/console/api-keys",
    howToGet: "访问 Moonshot 开放平台 -> API Keys -> 新建 API Key 并复制填入",
    description: "Moonshot AI Kimi user balance and cash credits.",
  },
  {
    id: "glm",
    name: "Zhipu GLM",
    shortName: "GLM",
    category: "llm_api",
    billingModel: "balance",
    source: "zhipu-open-balance",
    defaultPlan: "Coding Plan",
    monthlyPriceUsd: 30,
    brandColorDark: "#5CC8FF",
    brandColorLight: "#0E8EA6",
    envKeys: ["ZHIPU_API_KEY", "GLM_API_KEY", "BIGMODEL_API_KEY", "Z_AI_API_KEY"],
    defaultEndpoint: "https://open.bigmodel.cn/api/paas/v4",
    docUrl: "https://open.bigmodel.cn",
    consoleUrl: "https://open.bigmodel.cn/usercenter/apikeys",
    howToGet: "访问 智谱开放平台 (bigmodel.cn) -> 用户中心 -> API Keys",
    description: "Zhipu AI GLM / BigModel credit reports and coding plan usage.",
  },
  {
    id: "minimax",
    name: "MiniMax",
    shortName: "MiniMax",
    category: "llm_api",
    billingModel: "balance",
    source: "minimax-balance",
    defaultPlan: "Token Plan",
    monthlyPriceUsd: 15,
    brandColorDark: "#E87BA8",
    brandColorLight: "#B84776",
    envKeys: ["MINIMAX_API_KEY"],
    defaultEndpoint: "https://api.minimax.chat/v1",
    docUrl: "https://www.minimaxi.com",
    consoleUrl: "https://platform.minimaxi.com/user-center/basic-information/interface-key",
    howToGet: "访问 MiniMax 开放平台 -> 账户管理 -> 接口密钥复制填入",
    description: "MiniMax API cash balance and granted token credits.",
  },
  {
    id: "grok",
    name: "xAI Grok",
    shortName: "Grok",
    category: "llm_api",
    billingModel: "balance",
    source: "xai-api",
    defaultPlan: "SuperGrok",
    monthlyPriceUsd: 30,
    brandColorDark: "#C9CEDA",
    brandColorLight: "#5B6270",
    envKeys: ["XAI_API_KEY", "GROK_API_KEY"],
    defaultEndpoint: "https://api.x.ai/v1/api-key",
    docUrl: "https://x.ai",
    consoleUrl: "https://console.x.ai/",
    howToGet: "访问 xAI 控制台 (console.x.ai) -> API Keys -> Create Key",
    description: "xAI Grok API key balance, monthly limits, and model probes.",
  },
  {
    id: "openai",
    name: "OpenAI Platform",
    shortName: "OpenAI",
    category: "llm_api",
    billingModel: "balance",
    source: "openai-api-platform",
    defaultPlan: "API Platform",
    brandColorDark: "#10A37F",
    brandColorLight: "#0E8568",
    envKeys: ["OPENAI_API_KEY"],
    defaultEndpoint: "https://api.openai.com/v1",
    docUrl: "https://platform.openai.com/docs",
    consoleUrl: "https://platform.openai.com/usage",
    howToGet:
      "访问 OpenAI Platform -> Dashboard -> API Keys 创建 Key，并在 Usage 页面查看额度与充值",
    description: "OpenAI Developer Platform API credit balance, usage limits, and project grants.",
  },
  {
    id: "anthropic-api",
    name: "Anthropic API",
    shortName: "Anthropic",
    category: "llm_api",
    billingModel: "balance",
    source: "anthropic-admin-cost-report",
    defaultPlan: "Admin Cost API",
    brandColorDark: "#D97757",
    brandColorLight: "#C4623F",
    envKeys: ["ANTHROPIC_ADMIN_KEY", "ANTHROPIC_API_KEY"],
    defaultEndpoint: "https://api.anthropic.com/v1",
    docUrl: "https://platform.claude.com/docs/en/manage-claude/usage-cost-api",
    consoleUrl: "https://platform.claude.com/settings/admin-keys",
    howToGet:
      "访问 Anthropic Console -> Settings -> Admin API Keys 创建并复制填入（用于查询组织用量成本）",
    description: "Anthropic Admin API monthly cost report and credit balance tracking.",
  },
];

const PLAN_MONTHLY_PRICE_USD: Readonly<Record<string, Readonly<Record<string, number>>>> = {
  codex: {
    pro: 200,
    plus: 20,
    team: 30,
    business: 30,
    go: 8,
  },
  claude: {
    "max 20x": 200,
    max_20x: 200,
    max: 200,
    "max 5x": 100,
    max_5x: 100,
    pro: 20,
    team: 30,
  },
  antigravity: {
    ultra: 250,
    "google ai ultra": 250,
    pro: 20,
    "google ai pro": 20,
    gemini: 20,
  },
  opencodego: {
    "go plan": 20,
    go: 20,
    pro: 20,
  },
  mimo: {
    "token plan": 14,
    monthly: 14,
  },
  glm: {
    "coding plan": 30,
    pro: 30,
    lite: 10,
  },
  grok: {
    supergrok: 30,
    "supergrok heavy": 300,
    heavy: 300,
  },
  minimax: {
    "token plan": 15,
  },
};

const KNOWN_SUBSCRIPTION_MEAN_USD = (() => {
  const prices = PROVIDER_CATALOG.map((p) => p.monthlyPriceUsd).filter(
    (v): v is number => typeof v === "number" && v > 0,
  );
  if (prices.length === 0) return 20;
  return Number((prices.reduce((a, b) => a + b, 0) / prices.length).toFixed(2));
})();

export interface MonthlyPriceResolution {
  monthlyPriceUsd: number;
  estimated: boolean;
}

/**
 * Resolves a provider's monthly USD price for portfolio weighting (§4.3–4.4).
 * Unrecognized plans fall back to the mean of known catalog subscription prices and are flagged `estimated: true`.
 */
export function resolveProviderMonthlyPriceUsd(
  providerId: string,
  planType?: string | null,
  overrideUsd?: number | null,
): MonthlyPriceResolution {
  if (typeof overrideUsd === "number" && Number.isFinite(overrideUsd) && overrideUsd > 0) {
    return { monthlyPriceUsd: overrideUsd, estimated: false };
  }
  const id = providerId.toLowerCase();
  const planKey = planType?.trim().toLowerCase();
  if (planKey && PLAN_MONTHLY_PRICE_USD[id]?.[planKey] !== undefined) {
    return { monthlyPriceUsd: PLAN_MONTHLY_PRICE_USD[id][planKey]!, estimated: false };
  }
  const entry = PROVIDER_CATALOG.find((p) => p.id === id);
  if (entry?.monthlyPriceUsd !== undefined && entry.monthlyPriceUsd > 0) {
    return {
      monthlyPriceUsd: entry.monthlyPriceUsd,
      estimated: Boolean(planKey && planKey !== entry.defaultPlan.toLowerCase()),
    };
  }
  return { monthlyPriceUsd: KNOWN_SUBSCRIPTION_MEAN_USD, estimated: true };
}

const FX_TO_USD: Readonly<Record<string, number>> = {
  USD: 1,
  CNY: 1 / 7.2,
  RMB: 1 / 7.2,
  EUR: 1.08,
  GBP: 1.27,
  JPY: 1 / 150,
};

/** Normalizes any billing cycle and currency to an approximate monthly USD figure for weight math only (§4.4). */
export function normalizePriceToMonthlyUsd(
  amount: number,
  cycle: "monthly" | "annual" | "quarterly" | "weekly" = "monthly",
  currency = "USD",
): number {
  if (!Number.isFinite(amount) || amount <= 0) return KNOWN_SUBSCRIPTION_MEAN_USD;
  const fx = FX_TO_USD[currency.toUpperCase()] ?? 1;
  const usd = amount * fx;
  switch (cycle) {
    case "annual":
      return usd / 12;
    case "quarterly":
      return usd / 3;
    case "weekly":
      return usd * (30.44 / 7);
    case "monthly":
    default:
      return usd;
  }
}

export interface CatalogWindowMeta {
  windowSeconds: number | null;
  cadence: WindowCadence;
  scope: WindowScope;
  scopeLabel?: string;
}

const FIVE_HOURS_SEC = 5 * 3600;
const DAY_SEC = 24 * 3600;
const WEEK_SEC = 7 * DAY_SEC;
const MONTH_SEC = 30 * DAY_SEC;

/** Canonical window cadence & duration mapping table for catalog-defined window IDs (§2.2, §8). */
export const CATALOG_WINDOW_CADENCE_MAP: Readonly<Record<string, CatalogWindowMeta>> = {
  five_hour: { windowSeconds: FIVE_HOURS_SEC, cadence: "session", scope: "all" },
  "session.5h": { windowSeconds: FIVE_HOURS_SEC, cadence: "session", scope: "all" },
  "session.rolling": { windowSeconds: FIVE_HOURS_SEC, cadence: "session", scope: "all" },
  seven_day: { windowSeconds: WEEK_SEC, cadence: "weekly", scope: "all" },
  "weekly.all": { windowSeconds: WEEK_SEC, cadence: "weekly", scope: "all" },
  weekly: { windowSeconds: WEEK_SEC, cadence: "weekly", scope: "all" },
  seven_day_sonnet: {
    windowSeconds: WEEK_SEC,
    cadence: "weekly",
    scope: "model",
    scopeLabel: "Sonnet",
  },
  "weekly.sonnet": {
    windowSeconds: WEEK_SEC,
    cadence: "weekly",
    scope: "model",
    scopeLabel: "Sonnet",
  },
  seven_day_opus: {
    windowSeconds: WEEK_SEC,
    cadence: "weekly",
    scope: "model",
    scopeLabel: "Opus",
  },
  "weekly.opus": {
    windowSeconds: WEEK_SEC,
    cadence: "weekly",
    scope: "model",
    scopeLabel: "Opus",
  },
  seven_day_oauth_apps: {
    windowSeconds: WEEK_SEC,
    cadence: "weekly",
    scope: "model",
    scopeLabel: "OAuth Apps",
  },
  "weekly.oauth-apps": {
    windowSeconds: WEEK_SEC,
    cadence: "weekly",
    scope: "model",
    scopeLabel: "OAuth Apps",
  },
  "weekly.routines": {
    windowSeconds: WEEK_SEC,
    cadence: "weekly",
    scope: "model",
    scopeLabel: "Routines",
  },
  daily: { windowSeconds: DAY_SEC, cadence: "daily", scope: "all" },
  free_tier_daily: {
    windowSeconds: DAY_SEC,
    cadence: "daily",
    scope: "model",
    scopeLabel: "Free Tier",
  },
  monthly: { windowSeconds: MONTH_SEC, cadence: "monthly", scope: "all" },
  "monthly.token_plan": { windowSeconds: MONTH_SEC, cadence: "monthly", scope: "all" },
};

export function resolveCatalogWindowMeta(windowId: string): CatalogWindowMeta | null {
  const lower = windowId.trim().toLowerCase();
  const exact = CATALOG_WINDOW_CADENCE_MAP[lower];
  if (exact) return exact;
  if (lower.startsWith("weekly.")) {
    const label = windowId.slice("weekly.".length);
    return {
      windowSeconds: WEEK_SEC,
      cadence: "weekly",
      scope: "model",
      scopeLabel: label.charAt(0).toUpperCase() + label.slice(1),
    };
  }
  return null;
}

const AGENT_PROVIDER_META: Readonly<Record<string, ProviderCatalogEntry>> = {
  copilot: {
    id: "copilot",
    name: "GitHub Copilot",
    shortName: "Copilot",
    category: "coding_agent",
    billingModel: "subscription",
    source: "copilot-local-usage",
    defaultPlan: "Pro",
    brandColorDark: "#A78BFA",
    brandColorLight: "#7C3AED",
    envKeys: [],
    docUrl: "https://github.com/features/copilot",
    description: "GitHub Copilot local agent session and token usage telemetry.",
  },
  opencode: {
    id: "opencode",
    name: "OpenCode",
    shortName: "OpenCode",
    category: "coding_agent",
    billingModel: "subscription",
    source: "opencode-local-usage",
    defaultPlan: "Local Agent",
    brandColorDark: "#60A5FA",
    brandColorLight: "#2563EB",
    envKeys: [],
    docUrl: "https://opencode.ai",
    description: "OpenCode local agent session and token usage telemetry.",
  },
};

export function getProviderMeta(id: string): ProviderCatalogEntry {
  const norm = id.toLowerCase();
  const exactCatalog = PROVIDER_CATALOG.find((p) => p.id === norm);
  if (exactCatalog) return exactCatalog;
  const agentMeta =
    AGENT_PROVIDER_META[norm] ??
    (norm.includes("copilot") ? AGENT_PROVIDER_META.copilot : undefined);
  if (agentMeta) return agentMeta;
  const matchedCatalog = PROVIDER_CATALOG.find((p) => norm.includes(p.id));
  if (matchedCatalog) return matchedCatalog;
  return {
    id,
    name: id.charAt(0).toUpperCase() + id.slice(1),
    shortName: id,
    category: "custom",
    billingModel: "balance",
    source: "custom-api",
    defaultPlan: "Custom",
    envKeys: [`${id.toUpperCase()}_API_KEY`],
    description: `Custom configured provider ${id}`,
  };
}

export function getProviderBrandColor(
  providerId: string,
  theme: "dark" | "light" = "dark",
  fallbackIndex = 0,
): string {
  const meta = getProviderMeta(providerId);
  if (theme === "dark" && meta.brandColorDark) return meta.brandColorDark;
  if (theme === "light" && meta.brandColorLight) return meta.brandColorLight;
  const palette = theme === "dark" ? SERIES_BRAND_COLORS_DARK : SERIES_BRAND_COLORS_LIGHT;
  return palette[Math.abs(fallbackIndex) % palette.length]!;
}

export function formatCurrencyAmount(amount: number | null | undefined, currency = "USD"): string {
  if (amount === null || amount === undefined || !Number.isFinite(amount)) return "—";
  const sym = currency === "CNY" ? "¥" : currency === "EUR" ? "€" : "$";
  return `${sym}${amount.toFixed(2)}`;
}

export function isBalanceFirst(snapshot: QuotaSnapshot): boolean {
  if (snapshot.billingModel === "balance") return true;
  if (snapshot.balance && snapshot.balance.balances.length > 0 && snapshot.windows.length === 0)
    return true;
  return false;
}
