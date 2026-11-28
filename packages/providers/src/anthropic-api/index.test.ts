import { Effect } from "effect";
import { expect, test } from "vitest";
import { anthropicApiProvider } from "./index.js";

test("records official cost in dollars without inventing a credit balance", async () => {
  const snapshot = await Effect.runPromise(anthropicApiProvider.read({ apiKey: "admin-test", fetch: async () => new Response(JSON.stringify({ data: [{ results: [{ amount: "123.45", currency: "USD" }] }], has_more: false })) }));
  expect(snapshot.balance?.usage).toBe(1.2345);
  expect(snapshot.balance?.balances).toEqual([]);
});

test("rejects unauthorized and malformed cost reports without a balance", async () => {
  for (const response of [() => new Response("", { status: 401 }), () => new Response("{}")]) {
    const snapshot = await Effect.runPromise(anthropicApiProvider.read({ apiKey: "admin-test", fetch: async () => response() }));
    expect(["unauthenticated", "error"]).toContain(snapshot.status);
    expect(snapshot.balance).toBeUndefined();
    expect(JSON.stringify(snapshot)).not.toContain("admin-test");
  }
});

test("rejects an empty cost amount rather than estimating zero spend", async () => {
  const snapshot = await Effect.runPromise(anthropicApiProvider.read({ apiKey: "admin-test", fetch: async () => new Response(JSON.stringify({ data: [{ results: [{ amount: " ", currency: "USD" }] }], has_more: false })) }));
  expect(snapshot.status).toBe("error");
});
