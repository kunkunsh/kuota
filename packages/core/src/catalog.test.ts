import { describe, expect, it } from "vitest";
import { getProviderMeta, PROVIDER_CATALOG } from "./catalog.js";

describe("catalog metadata", () => {
  it("includes anthropic-api in PROVIDER_CATALOG", () => {
    const entry = PROVIDER_CATALOG.find((p) => p.id === "anthropic-api");
    expect(entry).toBeDefined();
    expect(entry?.name).toBe("Anthropic API");
    expect(entry?.billingModel).toBe("balance");
    expect(getProviderMeta("anthropic-api").id).toBe("anthropic-api");
  });

  it("resolves copilot and opencode metadata without polluting quota PROVIDER_CATALOG", () => {
    expect(PROVIDER_CATALOG.some((p) => p.id === "copilot")).toBe(false);
    expect(PROVIDER_CATALOG.some((p) => p.id === "opencode")).toBe(false);

    const copilot = getProviderMeta("copilot");
    expect(copilot.id).toBe("copilot");
    expect(copilot.name).toBe("GitHub Copilot");
    expect(copilot.shortName).toBe("Copilot");

    const opencode = getProviderMeta("opencode");
    expect(opencode.id).toBe("opencode");
    expect(opencode.name).toBe("OpenCode");
    expect(opencode.shortName).toBe("OpenCode");

    expect(getProviderMeta("opencodego").id).toBe("opencodego");
  });
});
