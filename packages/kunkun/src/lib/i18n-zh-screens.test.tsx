import * as React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { QuotaSnapshot } from "@kuota/core";
import { OverviewView } from "../components/views/overview-view.js";
import { I18nProvider, LanguageToggleButton } from "./i18n.js";

/**
 * Rendered-screen checks for the Chinese UI. The host locale is passed as `?locale=`, which
 * I18nProvider reads on first render, so the markup is the screen the user sees.
 */

/** Text a user reads: tags and attribute values removed. */
function visibleText(html: string): string {
  return html.replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim();
}

function renderWithLocale(locale: "en" | "zh", element: React.ReactElement): string {
  vi.stubGlobal("window", { location: { search: `?locale=${locale}` } });
  return renderToStaticMarkup(<I18nProvider>{element}</I18nProvider>);
}

const now = new Date("2026-11-27T00:00:00.000Z");
const snapshots: QuotaSnapshot[] = [
  {
    provider: "codex",
    status: "ok",
    fetchedAt: now.toISOString(),
    source: "codex-app-server",
    billingModel: "subscription",
    windows: [
      {
        windowId: "secondary",
        usedPercent: 40,
        remainingPercent: 60,
        resetAt: "2026-11-30T12:00:00.000Z",
        windowSeconds: 604_800,
        durationSource: "provider",
        cadence: "weekly",
        scope: "all",
      },
    ],
    errorCode: null,
  },
];

beforeEach(() => {
  vi.unstubAllGlobals();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("Chinese Overview screen", () => {
  it("shows no English Overview, Spending or Now labels under zh", () => {
    const text = visibleText(
      renderWithLocale("zh", <OverviewView snapshots={snapshots} now={now} />),
    );

    expect(text).not.toMatch(/\bOverview\b/);
    expect(text).not.toMatch(/\bSpending\b/);
    expect(text).not.toMatch(/\bNow\b/);
    expect(text).toContain("全览概览");
    expect(text).toContain("消费");
    expect(text).toContain("当前");
  });

  it("keeps the English labels under en", () => {
    const text = visibleText(
      renderWithLocale("en", <OverviewView snapshots={snapshots} now={now} />),
    );

    expect(text).toContain("Overview");
    expect(text).toContain("Spending");
    expect(text).toContain("Now");
  });
});

describe("Language toggle button", () => {
  it("shows the active Chinese locale and a Chinese title under zh", () => {
    const html = renderWithLocale("zh", <LanguageToggleButton />);

    expect(visibleText(html)).toBe("中");
    expect(html).toContain('title="切换为 English"');
    expect(html).toContain('aria-label="切换语言"');
    expect(html).not.toContain("Switch to English");
  });

  it("shows the active English locale and an English title under en", () => {
    const html = renderWithLocale("en", <LanguageToggleButton />);

    expect(visibleText(html)).toBe("EN");
    expect(html).toContain('title="Switch to 简体中文"');
    expect(html).toContain('aria-label="Toggle language"');
  });
});
