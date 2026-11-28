import { expect, test } from "vitest";
import { parseOpenCodeKeys } from "./opencode-auth.js";

test("imports only API keys from legacy OpenCode credentials", () => {
  expect(parseOpenCodeKeys({ moonshot: { type: "api", key: "secret" }, anthropic: { type: "oauth", refresh: "secret" }, openai: { type: "api", key: 12 } })).toEqual({ kimi: "secret" });
});
