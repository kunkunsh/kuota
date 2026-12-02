import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { PROVIDER_CATALOG, type QuotaHistoryEventV1 } from "@kuota/core";
import type { DropdownSelectProps } from "../ui/dropdown-select.js";

const capturedDropdowns: DropdownSelectProps<string>[] = [];

vi.mock("../ui/dropdown-select.js", async () => {
  const actual = await vi.importActual<typeof import("../ui/dropdown-select.js")>(
    "../ui/dropdown-select.js",
  );
  return {
    ...actual,
    DropdownSelect: (props: DropdownSelectProps<string>) => {
      capturedDropdowns.push(props);
      return actual.DropdownSelect(props);
    },
  };
});

import { HistoryView } from "./history-view.js";

const SAMPLE_EVENTS: QuotaHistoryEventV1[] = [
  {
    schemaVersion: 1,
    eventId: "evt-1",
    kind: "quota_observed",
    recordedAt: "2026-11-06T10:00:00.000Z",
    observedAt: "2026-11-06T10:00:00.000Z",
    deviceId: "test-dev",
    accountScope: null,
    provider: "codex",
    windowId: "primary",
    epochId: null,
    semantics: "fixed",
    startAt: null,
    resetAt: "2026-11-06T15:00:00.000Z",
    usedPercent: 30,
    remainingPercent: 70,
    source: "codex-app-server",
    state: "ok",
    errorCode: null,
  },
];

describe("HistoryView", () => {
  beforeEach(() => {
    capturedDropdowns.length = 0;
  });

  it("uses PROVIDER_CATALOG for provider options and omits hardcoded macOS path literal", () => {
    const html = renderToStaticMarkup(<HistoryView events={SAMPLE_EVENTS} />);
    const providerDropdown = capturedDropdowns.find((d) => d.labelPrefix === "Provider:");

    expect(providerDropdown).toBeDefined();
    const optionValues = providerDropdown!.options.map((o) => o.value);
    for (const entry of PROVIDER_CATALOG) {
      expect(optionValues).toContain(entry.id);
    }

    expect(html).not.toContain("~/Library/Application Support/kuota/history/");
    expect(html).toContain("kuota/history/");
  });

  it("triggers range and mode callbacks when changed", () => {
    const onRangeChange = vi.fn();
    const onModeChange = vi.fn();
    const onQueryChange = vi.fn();

    renderToStaticMarkup(
      <HistoryView
        events={SAMPLE_EVENTS}
        range="7d"
        mode="all-window"
        onRangeChange={onRangeChange}
        onModeChange={onModeChange}
        onQueryChange={onQueryChange}
      />,
    );

    const rangeDropdown = capturedDropdowns.find((d) => d.labelPrefix === "Range:");
    const modeDropdown = capturedDropdowns.find((d) => d.labelPrefix === "Forecast mode:");

    expect(rangeDropdown).toBeDefined();
    expect(modeDropdown).toBeDefined();

    rangeDropdown!.onChange("30d");
    expect(onRangeChange).toHaveBeenCalledWith("30d");
    expect(onQueryChange).toHaveBeenCalledWith({ range: "30d", mode: "all-window" });

    modeDropdown!.onChange("recent-activity");
    expect(onModeChange).toHaveBeenCalledWith("recent-activity");
    expect(onQueryChange).toHaveBeenCalledWith({ range: "7d", mode: "recent-activity" });
  });
});
