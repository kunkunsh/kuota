import { describe, expect, it } from "vitest";
import { Effect } from "effect";
import { grokProvider } from "./grok/index.js";
import { minimaxProvider } from "./minimax/index.js";
import { glmProvider } from "./glm/index.js";

describe("unavailable credit balances", () => {
  for (const provider of [grokProvider, minimaxProvider, glmProvider]) {
    it(`${provider.id} does not report zero when a response lacks a balance`, async () => {
      const snapshot = await Effect.runPromise(provider.read({
        apiKey: "test-secret",
        fetch: async () => new Response("{}", { status: 200 }),
      }));
      expect(snapshot.balance).toBeUndefined();
      expect(snapshot.status).not.toBe("ok");
    });
  }
});

it("reads xAI prepaid balance using a management key and team", async () => {
  const snapshot = await Effect.runPromise(grokProvider.read({ env: { XAI_MANAGEMENT_KEY: "test-management", XAI_TEAM_ID: "team-1" }, fetch: async () => new Response(JSON.stringify({ total: { val: "-1250" } })) }));
  expect(snapshot.balance?.balances[0]?.totalBalance).toBe(12.5);
});

it("does not interpret OpenRouter usage as a wallet balance", async () => {
  const { openrouterProvider } = await import("./openrouter/index.js");
  const snapshot = await Effect.runPromise(openrouterProvider.read({ apiKey: "test-secret", fetch: async () => new Response(JSON.stringify({ data: { usage: 7, limit: null } })) }));
  expect(snapshot.balance?.balances ?? []).toEqual([]);
});

for (const name of ["kimi", "deepseek"] as const) {
  it(`${name} rejects malformed balance responses`, async () => {
    const provider = name === "kimi" ? (await import("./kimi/index.js")).kimiProvider : (await import("./deepseek/index.js")).deepseekProvider;
    const body = name === "kimi" ? { data: {} } : { is_available: true, balance_infos: [{ currency: "USD", total_balance: "garbage" }] };
    const snapshot = await Effect.runPromise(provider.read({ apiKey: "test-secret", fetch: async () => new Response(JSON.stringify(body)) }));
    expect(snapshot.status).toBe("error");
    expect(snapshot.balance).toBeUndefined();
  });
}

for (const name of ["kimi", "deepseek", "openrouter"] as const) {
  it(`${name} records authentication failure rather than zero`, async () => {
    const provider = name === "kimi" ? (await import("./kimi/index.js")).kimiProvider : name === "deepseek" ? (await import("./deepseek/index.js")).deepseekProvider : (await import("./openrouter/index.js")).openrouterProvider;
    const snapshot = await Effect.runPromise(provider.read({ apiKey: "test-secret", fetch: async () => new Response("", { status: 401 }) }));
    expect(snapshot.status).toBe("unauthenticated");
    expect(JSON.stringify(snapshot)).not.toContain("test-secret");
  });
}

it("reads Kimi's reported available, voucher and cash balances", async () => {
  const { kimiProvider } = await import("./kimi/index.js");
  const snapshot = await Effect.runPromise(kimiProvider.read({ apiKey: "test-secret", fetch: async () => new Response(JSON.stringify({ data: { available_balance: 14.5, voucher_balance: 4.5, cash_balance: 10 } })) }));
  expect(snapshot.balance?.balances[0]).toMatchObject({ currency: "CNY", totalBalance: 14.5, grantedBalance: 4.5, toppedUpBalance: 10 });
});

it("reports xAI management authentication and malformed payload failures", async () => {
  for (const response of [() => new Response("", { status: 401 }), () => new Response("{}")]) {
    const snapshot = await Effect.runPromise(grokProvider.read({ env: { XAI_MANAGEMENT_KEY: "test-secret", XAI_TEAM_ID: "team" }, fetch: async () => response() }));
    expect(["unauthenticated", "error"]).toContain(snapshot.status);
    expect(JSON.stringify(snapshot)).not.toContain("test-secret");
  }
});

it("reads OpenRouter credit balance with a management key", async () => {
  const { openrouterProvider } = await import("./openrouter/index.js");
  const snapshot = await Effect.runPromise(openrouterProvider.read({ env: { OPENROUTER_MANAGEMENT_KEY: "test-management" }, fetch: async () => new Response(JSON.stringify({ data: { total_credits: 100.5, total_usage: 25.75 } })) }));
  expect(snapshot.balance?.balances[0]?.totalBalance).toBe(74.75);
  expect(JSON.stringify(snapshot)).not.toContain("test-management");
});

it("rejects empty GLM balances", async () => {
  const snapshot = await Effect.runPromise(glmProvider.read({ apiKey: "test-secret", fetch: async () => new Response(JSON.stringify({ total_balance: "" })) }));
  expect(snapshot.balance).toBeUndefined();
});

it("classifies a failed provider probe as an error", async () => {
  const { readAll } = await import("./registry.js");
  const [snapshot] = await Effect.runPromise(readAll(["kimi"], [{ id: "kimi", label: "Kimi", read: () => Effect.fail("failed") }]));
  expect(snapshot?.errorCode).toBe("PROVIDER_FAILED");
});

it("aborts an in-flight HTTP request when the probe is interrupted", async () => {
  let requestSignal: AbortSignal | null = null;
  const { kimiProvider } = await import("./kimi/index.js");
  const fiber = Effect.runFork(kimiProvider.read({ apiKey: "test-secret", fetch: async (_input, init) => {
    requestSignal = init?.signal ?? null;
    return new Promise<Response>((_resolve, reject) => init?.signal?.addEventListener("abort", () => reject(new Error("aborted"))));
  } }));
  await new Promise((resolve) => setTimeout(resolve, 10));
  const { Fiber } = await import("effect");
  await Effect.runPromise(Fiber.interrupt(fiber));
  expect(requestSignal?.aborted).toBe(true);
});

it("reads OpenAI organization cost without inventing a balance", async () => {
  const { openaiProvider } = await import("./openai/index.js");
  const snapshot = await Effect.runPromise(openaiProvider.read({ apiKey: "test-secret", fetch: async (input) => {
    const url = String(input);
    if (url.includes("/organization/costs")) return new Response(JSON.stringify({ data: [{ results: [{ amount: { value: 12.5, currency: "usd" } }] }], has_more: false }));
    if (url.endsWith("/me")) return new Response("{}");
    return new Response("{}", { status: 404 });
  } }));
  expect(snapshot.balance?.usage).toBe(12.5);
  expect(snapshot.balance?.balances).toEqual([]);
  expect(JSON.stringify(snapshot)).not.toContain("test-secret");
});

it("does not turn a malformed OpenAI costs response into zero spend", async () => {
  const { openaiProvider } = await import("./openai/index.js");
  const snapshot = await Effect.runPromise(openaiProvider.read({ apiKey: "test-secret", fetch: async () => new Response("{}") }));
  expect(snapshot.balance).toBeUndefined();
});
