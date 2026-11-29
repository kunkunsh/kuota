import { defineHttpProvider } from "../adapter.js";

export const minimaxProvider = defineHttpProvider({
  id: "minimax",
  label: "MiniMax",
  defaultBillingModel: "balance",
  category: "llm_api",
  envKeys: ["MINIMAX_API_KEY"],
  defaultBaseUrl: "https://api.minimax.chat/v1",
  docUrl: "https://www.minimaxi.com",
  fetchSnapshot: async () => ({
    status: "unavailable",
    source: "credit balance unavailable via API key",
    balance: null,
    windows: [],
  }),
});

export const readMiniMax = minimaxProvider.read;
