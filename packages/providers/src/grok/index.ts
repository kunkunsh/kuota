import { defineHttpProvider } from "../adapter.js";

export const grokProvider = defineHttpProvider({
  id: "grok",
  label: "xAI Grok",
  defaultBillingModel: "balance",
  category: "llm_api",
  envKeys: ["XAI_API_KEY", "GROK_API_KEY"],
  defaultBaseUrl: "https://api.x.ai/v1",
  docUrl: "https://docs.x.ai",
  requiresAuth: false,
  fetchSnapshot: async ({ env, fetch }) => {
    const key = env.XAI_MANAGEMENT_KEY;
    const team = env.XAI_TEAM_ID;
    if (!key || !team) return { status: "unavailable", source: "xAI management key and team required", balance: null, windows: [] };
    const res = await fetch(`https://management-api.x.ai/v1/billing/teams/${encodeURIComponent(team)}/prepaid/balance`, { headers: { Authorization: `Bearer ${key}` } });
    if (!res.ok) throw new Error(`xAI management HTTP ${res.status}`);
    const body: unknown = await res.json();
    if (!body || typeof body !== "object" || !("total" in body) || !body.total || typeof body.total !== "object" || !("val" in body.total) || typeof body.total.val !== "string" || !/^-?\d+$/.test(body.total.val)) throw new Error("Invalid xAI balance");
    const value = Number(body.total.val);
    if (!Number.isSafeInteger(value)) throw new Error("Invalid xAI balance");
    return { status: "ok", source: "management-api.x.ai", balance: { balances: [{ currency: "USD", totalBalance: -value / 100 }] }, windows: [] };
  },
});

export const readGrok = grokProvider.read;
