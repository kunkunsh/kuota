import { defineHttpProvider } from "../adapter.js";

export const kimiProvider = defineHttpProvider({
  id: "kimi",
  label: "Moonshot Kimi",
  defaultBillingModel: "balance",
  category: "llm_api",
  envKeys: ["MOONSHOT_API_KEY", "KIMI_API_KEY"],
  defaultBaseUrl: "https://api.moonshot.cn/v1",
  docUrl: "https://platform.moonshot.cn/docs",
  fetchSnapshot: async ({ apiKey, baseUrl, fetch }) => {
    const url = `${baseUrl.replace(/\/$/, "")}/users/me/balance`;
    const res = await fetch(url, {
      headers: {
        Authorization: `Bearer ${apiKey}`,
        Accept: "application/json",
      },
    });

    if (!res.ok) {
      throw new Error(`Moonshot Kimi API error: HTTP ${res.status}`);
    }

    const json = (await res.json()) as any;
    const data = json?.data ?? {};

    const amount = (value: unknown) => typeof value === "number" || typeof value === "string" && value.trim() ? Number(value) : NaN;
    const available = amount(data.available_balance);
    const voucher = data.voucher_balance == null ? undefined : amount(data.voucher_balance);
    const cash = data.cash_balance == null ? undefined : amount(data.cash_balance);
    if (!Number.isFinite(available) || voucher !== undefined && !Number.isFinite(voucher) || cash !== undefined && !Number.isFinite(cash)) throw new Error("Invalid balance response");

    return {
      status: "ok",
      source: "api.moonshot.cn",
      balance: {
        balances: [
          {
            currency: "CNY",
            totalBalance: available,
            grantedBalance: voucher,
            toppedUpBalance: cash,
          },
        ],
      },
      windows: [],
    };
  },
});

export const readKimi = kimiProvider.read;
