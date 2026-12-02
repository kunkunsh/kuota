import * as React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { CreditRecord } from "@kuota/core";
import {
  CreditsSection,
  CreditsWarningsControl,
  getUnavailableCreditRecords,
} from "./credits-section.js";

function makeRecord(
  overrides: Partial<CreditRecord> & Pick<CreditRecord, "provider" | "status">,
): CreditRecord {
  return {
    schemaVersion: 1,
    observedAt: "2026-12-01T10:00:00.000Z",
    accountLabel: "default",
    currency: null,
    remaining: null,
    granted: null,
    toppedUp: null,
    spend: null,
    expiresAt: null,
    source: "official",
    confidence: "unknown",
    ...overrides,
  };
}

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

const SAMPLE_RECORDS: CreditRecord[] = [
  // Older error that should be deduplicated against the newer one below
  makeRecord({
    provider: "deepseek",
    source: "official",
    status: "unavailable",
    observedAt: "2026-12-01T08:00:00.000Z",
  }),
  makeRecord({
    provider: "deepseek",
    source: "official",
    status: "error",
    observedAt: "2026-12-01T12:00:00.000Z",
  }),
  makeRecord({
    provider: "openrouter",
    source: "official",
    status: "unavailable",
    observedAt: "2026-12-01T12:00:00.000Z",
  }),
  // Older error that later recovered to "ok" should NOT show as unavailable
  makeRecord({
    provider: "anthropic-api",
    source: "official",
    status: "error",
    observedAt: "2026-12-01T09:00:00.000Z",
  }),
  makeRecord({
    provider: "anthropic-api",
    source: "official",
    status: "ok",
    currency: "USD",
    remaining: 18.5,
    observedAt: "2026-12-01T12:00:00.000Z",
  }),
];

describe("CreditsSection", () => {
  it("hides unavailable provider lines by default and renders the warning button in the header", () => {
    const html = renderToStaticMarkup(<CreditsSection initialRecords={SAMPLE_RECORDS} />);

    expect(html).toContain("flex items-center justify-between gap-2");
    expect(html).toContain("Credits &amp; Wallets");
    expect(html).toContain("2 unavailable");
    expect(html).toContain('type="button"');
    expect(html).toContain('aria-expanded="false"');

    expect(html).not.toContain("Could not read balance");
    expect(html).not.toContain("Balance unavailable via API");
    expect(html).not.toContain('role="dialog"');
  });

  it("opens the floating popover with unavailable provider details when the warning button is clicked", () => {
    const unavailable = getUnavailableCreditRecords(SAMPLE_RECORDS);
    expect(unavailable.map((r) => `${r.provider}:${r.status}`)).toEqual([
      "deepseek:error",
      "openrouter:unavailable",
    ]);

    let showWarnings = false;
    const toggle = () => {
      showWarnings = !showWarnings;
    };
    const identityT = (_key: string, fallback?: string) => fallback ?? _key;

    const closedTree = CreditsWarningsControl({
      unavailableRecords: unavailable,
      showWarnings,
      onToggle: toggle,
      t: identityT,
    });
    const closedButton = collectElements(
      closedTree,
      (el) => el.type === "button",
    )[0];
    expect(closedButton).toBeDefined();
    expect(closedButton!.props["aria-expanded"]).toBe(false);
    expect(closedButton!.props.type).toBe("button");

    // Simulate clicking the warning button
    closedButton!.props.onClick();
    expect(showWarnings).toBe(true);

    const openHtml = renderToStaticMarkup(
      <CreditsSection
        initialRecords={SAMPLE_RECORDS}
        showWarnings={showWarnings}
        onToggleWarnings={toggle}
      />,
    );

    expect(openHtml).toContain('aria-expanded="true"');
    expect(openHtml).toContain('role="dialog"');
    expect(openHtml).toContain("z-20");
    expect(openHtml).toContain("rounded-xl border border-[var(--app-border-strong)] bg-[var(--app-raised)] p-3 shadow-xl");
    expect(openHtml).toContain("deepseek");
    expect(openHtml).toContain("Could not read balance");
    expect(openHtml).toContain("openrouter");
    expect(openHtml).toContain("Balance unavailable via API");
    expect(openHtml).not.toContain("anthropic-api (official)");

    // Clicking again closes the popover
    const openTree = CreditsWarningsControl({
      unavailableRecords: unavailable,
      showWarnings,
      onToggle: toggle,
      t: identityT,
    });
    const openButton = collectElements(openTree, (el) => el.type === "button")[0];
    openButton!.props.onClick();
    expect(showWarnings).toBe(false);
  });

  it("omits the warning button when all providers are ok", () => {
    const okRecords: CreditRecord[] = [
      makeRecord({
        provider: "deepseek",
        source: "official",
        status: "ok",
        currency: "USD",
        remaining: 10,
      }),
    ];

    const html = renderToStaticMarkup(<CreditsSection initialRecords={okRecords} />);
    expect(html).not.toContain("unavailable");
    expect(html).not.toContain('role="dialog"');
  });
});
