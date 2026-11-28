// Anthropic's Admin API reports cost, not a prepaid credit balance.
import { defineHttpProvider } from "../adapter.js";
export const anthropicApiProvider = defineHttpProvider({
  id: "anthropic-api", label: "Anthropic API", defaultBillingModel: "balance", category: "llm_api",
  envKeys: ["ANTHROPIC_ADMIN_KEY", "ANTHROPIC_API_KEY"], defaultBaseUrl: "https://api.anthropic.com/v1", docUrl: "https://platform.claude.com/docs/en/manage-claude/usage-cost-api",
  fetchSnapshot: async ({ apiKey, baseUrl, fetch }) => {
    const now = new Date();
    const start = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1)).toISOString();
    const url = new URL(`${baseUrl.replace(/\/$/, "")}/organizations/cost_report`);
    url.searchParams.set("starting_at", start);
    url.searchParams.set("limit", "31");
    const res = await fetch(url, { headers: { "x-api-key": apiKey ?? "", "anthropic-version": "2023-06-01" } });
    if (!res.ok) throw new Error(`Anthropic cost report HTTP ${res.status}`);
    const data: unknown = await res.json();
    if (!data || typeof data !== "object" || !("data" in data) || !Array.isArray(data.data) || ("has_more" in data && data.has_more !== false)) throw new Error("Invalid cost report");
    let cents = 0;
    for (const bucket of data.data) {
      if (!bucket || typeof bucket !== "object" || !("results" in bucket) || !Array.isArray(bucket.results)) throw new Error("Invalid cost bucket");
      for (const item of bucket.results) {
        if (!item || typeof item !== "object" || typeof item.amount !== "string" || !/^-?\d+(?:\.\d+)?$/.test(item.amount) || item.currency !== "USD" || !Number.isFinite(Number(item.amount))) throw new Error("Invalid cost amount");
        cents += Number(item.amount);
      }
    }
    return { status: "partial", source: "api.anthropic.com", balance: { balances: [], usage: cents / 100 }, windows: [] };
  },
});
