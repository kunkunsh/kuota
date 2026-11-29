import { defineHttpProvider } from "../adapter.js";
import { normalizeWindow, type QuotaWindow } from "@kuota/core";

export const openrouterProvider = defineHttpProvider({
  id: "openrouter",
  label: "OpenRouter",
  defaultBillingModel: "hybrid",
  category: "aggregator",
  envKeys: ["OPENROUTER_MANAGEMENT_KEY", "OPEN_ROUTER_API_KEY", "OPENROUTER_API_KEY"],
  defaultBaseUrl: "https://openrouter.ai/api/v1",
  docUrl: "https://openrouter.ai/docs",
  fetchSnapshot: async ({ apiKey, baseUrl, fetch, env }) => {
    if (env.OPENROUTER_MANAGEMENT_KEY) {
      const res = await fetch(`${baseUrl.replace(/\/$/, "")}/credits`, { headers: { Authorization: `Bearer ${env.OPENROUTER_MANAGEMENT_KEY}` } });
      if (!res.ok) throw new Error(`OpenRouter credits HTTP ${res.status}`);
      const body: unknown = await res.json();
      if (!body || typeof body !== "object" || !("data" in body) || !body.data || typeof body.data !== "object" || !("total_credits" in body.data) || !("total_usage" in body.data) || typeof body.data.total_credits !== "number" || typeof body.data.total_usage !== "number" || !Number.isFinite(body.data.total_credits) || !Number.isFinite(body.data.total_usage)) throw new Error("Invalid credits response");
      return { status: "ok", source: "openrouter.ai-api", windows: [], balance: { balances: [{ currency: "USD", totalBalance: body.data.total_credits - body.data.total_usage }], usage: body.data.total_usage } };
    }
    const url = baseUrl.endsWith("/auth/key") ? baseUrl : `${baseUrl}/auth/key`;
    const res = await fetch(url, {
      headers: {
        Authorization: `Bearer ${apiKey}`,
        Accept: "application/json",
      },
    });

    if (!res.ok) {
      throw new Error(`OpenRouter API error: HTTP ${res.status}`);
    }

    const json = (await res.json()) as any;
    const data = json?.data ?? {};

    const usageUSD = typeof data.usage === "number" ? data.usage : 0;
    const limitUSD = typeof data.limit === "number" ? data.limit : null;
    const remainingLimit = typeof data.limit_remaining === "number" ? data.limit_remaining : null;

    const windows: QuotaWindow[] = [];
    if (data.free_model_daily_requests) {
      const free = data.free_model_daily_requests;
      const usedPct = free.limit > 0 ? (free.used / free.limit) * 100 : 0;
      windows.push(
        normalizeWindow({
          windowId: "free_tier_daily",
          usedPercent: usedPct,
          resetAt: data.limit_reset,
        }),
      );
    }

    return {
      status: "ok",
      source: "openrouter.ai-api",
      windows,
      balance: {
        balances: [],
        usage: Number(usageUSD.toFixed(4)),
        limit: limitUSD,
      },
    };
  },
});

export const readOpenRouter = openrouterProvider.read;
