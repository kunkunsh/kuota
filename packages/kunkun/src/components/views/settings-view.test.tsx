import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { computeTrayTitle, type QuotaSnapshot } from "@kuota/core";
import { SettingsView } from "./settings-view.js";

const NOW = new Date("2026-11-27T00:00:00.000Z");

describe("SettingsView", () => {
  it("computes Status Bar Display Format previews from snapshots via computeTrayTitle", () => {
    const snapshots: QuotaSnapshot[] = [
      {
        provider: "claude",
        status: "ok",
        fetchedAt: NOW.toISOString(),
        source: "claude-oauth-usage",
        billingModel: "subscription",
        planType: "Max 20x",
        windows: [
          {
            windowId: "weekly.all",
            usedPercent: 30,
            remainingPercent: 70,
            resetAt: "2026-11-30T12:00:00.000Z",
            windowSeconds: 604_800,
            durationSource: "catalog",
            cadence: "weekly",
            scope: "all",
          },
        ],
        errorCode: null,
      },
      {
        provider: "codex",
        status: "ok",
        fetchedAt: NOW.toISOString(),
        source: "codex-app-server",
        billingModel: "subscription",
        planType: "Pro",
        windows: [
          {
            windowId: "secondary",
            usedPercent: 88,
            remainingPercent: 12,
            resetAt: "2026-11-29T12:00:00.000Z",
            windowSeconds: 604_800,
            durationSource: "provider",
            cadence: "weekly",
            scope: "all",
          },
        ],
        errorCode: null,
      },
      {
        provider: "deepseek",
        status: "ok",
        fetchedAt: NOW.toISOString(),
        source: "deepseek-user-balance",
        billingModel: "balance",
        windows: [],
        balance: {
          isAvailable: true,
          balances: [
            {
              currency: "USD",
              totalBalance: 9.25,
              usage: 9.25,
            },
          ],
        },
        errorCode: null,
      },
    ];

    const html = renderToStaticMarkup(<SettingsView snapshots={snapshots} now={NOW} />);

    expect(html).toContain(computeTrayTitle(snapshots, "aggregate", null, NOW));
    expect(html).toContain(computeTrayTitle(snapshots, "primary_percent", null, NOW));
    expect(html).toContain(computeTrayTitle(snapshots, "lowest_quota", null, NOW));
    expect(html).toContain(computeTrayTitle(snapshots, "wallet_spend", null, NOW));
    expect(html).toContain(computeTrayTitle(snapshots, "provider_label", null, NOW));

    expect(html).not.toContain("33%");
    expect(html).not.toContain("55%");
    expect(html).not.toContain("! 8%");
    expect(html).not.toContain("$24.07");
    expect(html).not.toContain("Claude 55%");
    expect(html).not.toContain("16 MiB");
    expect(html).toContain("Measured Session Footprint");
  });

  it("renders fallback dashes for tray previews when snapshots are empty", () => {
    const html = renderToStaticMarkup(<SettingsView snapshots={[]} now={NOW} />);

    expect(html).not.toContain("33%");
    expect(html).not.toContain("$24.07");
    expect(html).not.toContain("Claude 55%");
    expect(html).not.toContain("16 MiB");
  });
});
