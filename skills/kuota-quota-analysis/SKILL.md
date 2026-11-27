---
name: kuota-quota-analysis
description: Analyze Codex, Claude Code, and Antigravity subscription quota durability, local token totals, cache usage, model mix, White Pace, per-window burn, session disk footprint, and equivalent API spend. Use for Kuota durability JSON, the Drive dashboard, the Web App report, or the daily quota digest.
---

# Kuota quota analysis

## Read and export

Use the installed `~/.local/bin/kuota` if the CLI is absent from PATH.

```sh
kuota durability --days 90 --json
kuota durability --days all --json
kuota storage --json
kuota report --days 7 --out /path/to/reports
kuota web --durability
```

Open **Durability & ROI** in the local Web App. Use the 7-, 30-, or 90-day lookback or **All history**. Select a chart bar or date in **Daily totals** to open the day’s model counters and quota snapshots. **Export Drive HTML** keeps the drill-down available offline. `GET /api/durability?days=7` returns schema version 1 JSON from the local Web App server. It includes the same metrics plus the optional default pricing sidecar. Pass `days=all` to read all available local records and journal history. Long ranges scan more files, and the newest day can change as sessions continue.

On this Mac, the 30-minute launchd job refreshes the following under `~/Library/CloudStorage/GoogleDrive-huakun.shen@gmail.com/My Drive/projects/kuota/Reports/`.

- `quota-durability-data.json`
- `quota-durability-dashboard-latest.html`
- `daily/YYYY-MM-DD/usage-report.json` and `usage-report.html`
- `daily/index.html`

Refresh the same archive with `kuota report --days 7 --daily-root /path/to/reports`. The archive date uses the report machine’s timezone. Repeated exports update that date’s snapshot while existing dates stay available. Daily model rows include total input, uncached input, cache reads and creation, output, reasoning, token records, and distinct sessions. Daily quota snapshots retain the last observation by pool and reset that day.

Read these existing files for the daily digest and mention their `generatedAt`. If a fresh measurement is needed, run `kuota collect --once --json --zero-token` before generating a report. The scheduled collector uses local Codex counters, file-based Claude quota or Claude Desktop history, and verified Antigravity `/usage`. It makes no inference requests and never starts a digest agent. Do not enable interactive login, Claude PTY fallback, or Keychain reads for the unattended job. The Antigravity probe is skipped after a version change until the slash command is reverified.

## Inspect session disk footprint

Open **Session storage** under **Durability & ROI**, or read `GET /api/storage` from the local Web App. The same inventory is available from `kuota storage --json`. It reports allocated blocks, logical bytes, file counts, and Codex session months for the default local folders. Worktree and support data are labeled alongside session files. The scan reads filesystem metadata, skips symlinks and nested mounts, counts hard-linked file blocks once, and leaves all files in place.

## Interpret the evidence

- `totals`, `daily`, and `models` describe local usage within the selected lookback. Daily buckets use the machine timezone. Mix share uses uncached input, cache writes, and output. Reasoning is already included in output.
- `windows` groups account quota samples by scope, pool, source, and reset epoch. Estimates pair (first, last] local records with measured quota movement. Codex reset seconds can drift slightly. Archived Codex observations remain visible with unverified scope. Mixed-format transcripts use cumulative counters consistently across lookbacks, and may omit exact-only records. Competing overlapping epochs, stale samples, unverified scopes, and gaps can leave a window unpaired.
- `tokensPer1Pct` and `projectedWeeklyTokens` are observed local-token equivalents at that mix. They are neither provider limits nor guaranteed capacity. Separate cache reads, cache writes, and uncached input when comparing models. Do not add overlapping quota windows together.
- `burnRatePctPerHour` is percentage points per hour over the observed interval. A positive `whitePaceDeltaPoints` is ahead of linear time pace at that observation.
- Other machines, clients, and accounts can contribute to the quota meter. Call out low confidence and missing Claude snapshots rather than converting them into zero usage. Keep raw logs and credentials local.

## Optional AI pricing and verdict

Use current official API pricing and subscription pages when asked to add cost analysis. Quote USD per million tokens, source each row with its official HTTPS URL, and record the research timestamp. If a subscription-only model has no official API equivalent, omit it or disclose the proxy model and what share of usage it covers. Unknown prices are null where allowed. Do not invent a price or apply uncached rates to cache hits silently.

Use one period and currency for both sides of each ROI estimate. Multiply each known token bucket by its matched rate per million. Use the same-period subscription cost with any proration or tax assumptions in `basis`. Where the cost is unknown or zero, use a null ROI multiple. Treat the result as a price comparison for matched local usage.

Write a private schema version 1 JSON file to `~/Library/Application Support/kuota/ai-insights.json` so the Web App can find it. A one-off report can select another file with `kuota report --insights /path/to/ai-insights.json --out /path/to/reports`. The Web App always reads the configured local default and accepts no caller-supplied filename. Write the file atomically. The report remains usable when the sidecar is missing or invalid.

The root fields are `schemaVersion` (1), `researchedAt` (UTC ISO), `prices`, `tiers`, `estimates`, `diagnosis` (plain text), and `recommendations` (plain-text array). Use empty arrays for unavailable sections.

| Array | Entry fields |
| --- | --- |
| `prices` | `model`, `inputUsdPerMillion`, `cacheReadUsdPerMillion` (nullable), `cacheWriteUsdPerMillion` (optional and nullable), `outputUsdPerMillion`, `sourceUrl` |
| `tiers` | `provider`, `name`, `monthlyUsd` (nullable), `terms`, `sourceUrl` |
| `estimates` | `label`, `periodFrom`, `periodTo` (UTC ISO), `equivalentApiSpendUsd`, `subscriptionCostUsd` (nullable), `roiMultiple` (nullable), `basis` |
