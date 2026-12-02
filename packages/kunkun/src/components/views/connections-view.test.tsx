import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { QuotaSnapshot } from "@kuota/core";
import { ConnectionsView, parseCustomProvidersFromConfig } from "./connections-view.js";

describe("ConnectionsView custom providers", () => {
  it("parses valid custom providers and ignores invalid entries", () => {
    const parsed = parseCustomProvidersFromConfig([
      {
        id: "local-vllm",
        name: "Local vLLM",
        endpoint: "http://127.0.0.1:8000/v1",
        billingModel: "usage",
      },
      { id: "", name: "Invalid", endpoint: "https://example.com", billingModel: "balance" },
      { id: "bad-model", name: "Bad", endpoint: "https://example.com", billingModel: "unknown" },
    ]);
    expect(parsed).toEqual([
      {
        id: "local-vllm",
        name: "Local vLLM",
        endpoint: "http://127.0.0.1:8000/v1",
        billingModel: "usage",
      },
    ]);
  });

  it("does not fake Connected badge for unprobed custom providers and shows real status when probed", () => {
    const customProviders = [
      {
        id: "my-relay",
        name: "My Relay",
        endpoint: "https://relay.example.com/v1",
        billingModel: "balance" as const,
      },
      {
        id: "local-vllm",
        name: "Local vLLM",
        endpoint: "http://127.0.0.1:8000/v1",
        billingModel: "usage" as const,
      },
    ];

    const unprobedHtml = renderToStaticMarkup(
      <ConnectionsView snapshots={[]} initialCustomProviders={customProviders} />,
    );
    expect(unprobedHtml).toContain("My Relay");
    expect(unprobedHtml).toContain("Pending probe");
    expect(unprobedHtml).not.toContain("Connected</span>");

    const snapshots: QuotaSnapshot[] = [
      {
        provider: "my-relay",
        status: "ok",
        fetchedAt: "2026-12-01T12:00:00.000Z",
        source: "https://relay.example.com/v1",
        billingModel: "balance",
        windows: [],
        errorCode: null,
      },
      {
        provider: "local-vllm",
        status: "error",
        fetchedAt: "2026-12-01T12:00:00.000Z",
        source: "http://127.0.0.1:8000/v1",
        billingModel: "usage",
        windows: [],
        errorCode: "TIMEOUT",
      },
    ];

    const probedHtml = renderToStaticMarkup(
      <ConnectionsView snapshots={snapshots} initialCustomProviders={customProviders} />,
    );
    expect(probedHtml).toContain("Connected");
    expect(probedHtml).toContain("TIMEOUT");
    expect(probedHtml).toContain("Remove custom provider My Relay");
  });
});
