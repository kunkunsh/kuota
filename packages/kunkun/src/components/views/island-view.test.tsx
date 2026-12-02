import * as React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { QuotaSnapshot } from "@kuota/core";
import { IslandView, LauncherActions } from "./island-view.js";

const NOW = new Date("2026-11-27T00:00:00.000Z");

function collectElements(
  node: React.ReactNode,
  predicate: (el: React.ReactElement<any>) => boolean,
  acc: React.ReactElement<any>[] = [],
): React.ReactElement<any>[] {
  if (!node || typeof node === "boolean" || typeof node === "string" || typeof node === "number") {
    return acc;
  }
  if (Array.isArray(node)) {
    for (const child of node) collectElements(child, predicate, acc);
    return acc;
  }
  if (React.isValidElement(node)) {
    const el = node as React.ReactElement<any>;
    if (predicate(el)) acc.push(el);
    if (el.props?.children) collectElements(el.props.children, predicate, acc);
  }
  return acc;
}

describe("IslandView", () => {
  it("renders live snapshot data in Tab (B) and removes hardcoded mock cards", () => {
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
            usedPercent: 28,
            remainingPercent: 72,
            resetAt: "2026-11-30T00:00:00.000Z",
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
            usedPercent: 65,
            remainingPercent: 35,
            resetAt: "2026-12-01T12:00:00.000Z",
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
        planType: "Prepaid Wallet",
        windows: [],
        balance: {
          isAvailable: true,
          balances: [
            {
              currency: "USD",
              totalBalance: 14.5,
              toppedUpBalance: 14.5,
              grantedBalance: 0,
            },
          ],
        },
        errorCode: null,
      },
    ];

    const html = renderToStaticMarkup(<IslandView snapshots={snapshots} now={NOW} mode="island" />);

    expect(html).toContain("72% left");
    expect(html).toContain("35% left");
    expect(html).toContain("$14.50");
    expect(html).toContain("USD available");
    expect(html).toContain("agg");

    expect(html).not.toContain("$3.68");
    expect(html).not.toContain("OpenCode Go");
    expect(html).not.toContain("57% left");
    expect(html).not.toContain("42% left");
    expect(html).not.toContain("59% left");
  });

  it("renders an honest empty state in Tab (B) when no live snapshots are available", () => {
    const html = renderToStaticMarkup(<IslandView snapshots={[]} now={NOW} mode="island" />);
    expect(html).toContain("No live snapshots available");
    expect(html).not.toContain("$3.68");
    expect(html).not.toContain("OpenCode Go");
  });

  it("wires Refresh and Set alerts buttons in Tab (A) Kunkun Launcher", () => {
    const onRefresh = vi.fn();
    const onNavigate = vi.fn();
    const onOpenDashboard = vi.fn();

    const html = renderToStaticMarkup(
      <IslandView
        snapshots={[]}
        now={NOW}
        mode="launcher"
        onRefresh={onRefresh}
        onNavigate={onNavigate}
        onOpenDashboard={onOpenDashboard}
      />,
    );
    expect(html).toContain("<button");
    expect(html).toContain("Refresh");
    expect(html).toContain("Set alerts");

    const tree = LauncherActions({
      onRefresh,
      onNavigate,
      onOpenDashboard,
    });

    const buttons = collectElements(tree, (el) => el.type === "button");
    const refreshBtn = buttons.find((b) =>
      collectElements(b.props.children, (el) => el.type === "span" && el.props.children === "Refresh")
        .length > 0,
    );
    const alertsBtn = buttons.find((b) =>
      collectElements(
        b.props.children,
        (el) => el.type === "span" && el.props.children === "Set alerts",
      ).length > 0,
    );

    expect(refreshBtn).toBeDefined();
    expect(alertsBtn).toBeDefined();

    refreshBtn!.props.onClick();
    alertsBtn!.props.onClick();

    expect(onRefresh).toHaveBeenCalledTimes(1);
    expect(onNavigate).toHaveBeenCalledWith("/alerts");
  });
});
