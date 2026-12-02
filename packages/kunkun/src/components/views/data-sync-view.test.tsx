import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { QuotaHistoryEventV1, QuotaSnapshot } from "@kuota/core";
import { DataSyncView, selectLatestTelemetryPayload } from "./data-sync-view.js";

const SAMPLE_EVENT: QuotaHistoryEventV1 = {
  schemaVersion: 1,
  kind: "quota_observed",
  eventId: "evt-live-987654",
  observedAt: "2026-12-01T12:00:00.000Z",
  recordedAt: "2026-12-01T12:00:02.000Z",
  provider: "codex",
  accountScope: null,
  deviceId: "device-hash",
  windowId: "secondary",
  epochId: "2026-12-07T00:00:00.000Z",
  semantics: "fixed",
  startAt: "2026-11-30T00:00:00.000Z",
  resetAt: "2026-12-07T00:00:00.000Z",
  usedPercent: 31,
  remainingPercent: 69,
  source: "codex-app-server",
  state: "ok",
  errorCode: null,
};

const SAMPLE_SNAPSHOT: QuotaSnapshot = {
  provider: "claude",
  status: "ok",
  fetchedAt: "2026-12-01T14:00:00.000Z",
  source: "claude-oauth-usage",
  billingModel: "subscription",
  windows: [
    {
      windowId: "weekly.all",
      usedPercent: 25,
      remainingPercent: 75,
      resetAt: "2026-12-06T00:00:00.000Z",
      windowSeconds: 604_800,
      durationSource: "catalog",
      cadence: "weekly",
      scope: "all",
    },
  ],
  errorCode: null,
};

describe("DataSyncView", () => {
  it("removes fake samplePayload, fake toggles, and hardcoded macOS path", () => {
    const html = renderToStaticMarkup(<DataSyncView events={[]} snapshots={[]} />);
    expect(html).not.toContain("~/Library/Application Support/kuota/history");
    expect(html).not.toContain("2026-11-06");
    expect(html).not.toContain("42.5");
    expect(html).not.toContain("Research Pool");
    expect(html).toContain("kuota/history/");
    expect(html).toContain("No telemetry payloads recorded yet");
    expect(html).toContain("Checkpoint Ledger Sync");
  });

  it("populates Payload Inspector from latest event and falls back to latest snapshot", () => {
    expect(selectLatestTelemetryPayload([SAMPLE_EVENT], [SAMPLE_SNAPSHOT])?.kind).toBe("event");
    expect(selectLatestTelemetryPayload([], [SAMPLE_SNAPSHOT])?.kind).toBe("snapshot");
    expect(selectLatestTelemetryPayload([], [])).toBeNull();

    const eventHtml = renderToStaticMarkup(
      <DataSyncView events={[SAMPLE_EVENT]} snapshots={[SAMPLE_SNAPSHOT]} />,
    );
    expect(eventHtml).toContain("Latest History Event");
    expect(eventHtml).toContain("evt-live-987654");

    const snapHtml = renderToStaticMarkup(<DataSyncView events={[]} snapshots={[SAMPLE_SNAPSHOT]} />);
    expect(snapHtml).toContain("Latest Redacted Snapshot");
    expect(snapHtml).toContain("claude-oauth-usage");
  });
});
