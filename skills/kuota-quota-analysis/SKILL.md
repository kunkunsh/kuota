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
kuota credits --json
kuota credits --since 90d --json
kuota checkpoint list --since 30d --json
kuota drift --json
kuota collector status
kuota report --days 7 --out /path/to/reports
kuota report --days 7 --html > quota-durability-dashboard.html
kuota web --durability
```

`GET /api/credits?since=30d` reads local credit observations; `since=all` reads all retained observations. Credits & Wallets on Overview separates currencies. These records contain no credentials. An unavailable balance is not zero; estimated grant balances depend on the configured grant and reported spend. The legacy OpenCode `auth.json` import requires `"importOpenCodeKeys": true` in Kuota config; it does not import OAuth or newer OpenCode database credentials. Anthropic costs require `ANTHROPIC_ADMIN_KEY`; OpenRouter prepaid balance requires `OPENROUTER_MANAGEMENT_KEY`; xAI prepaid balance requires both `XAI_MANAGEMENT_KEY` and `XAI_TEAM_ID`. Do not include key values in reports. Configure rules in `~/.kuota/config.json` under `creditGrants`, for example `[{"provider":"anthropic-api","accountLabel":"default","currency":"USD","amount":200,"day":1,"timezone":"UTC"}]`. Cost-derived estimates currently require a UTC day-1 rule; other timezone-aware rules record the grant and expiry with an unavailable balance until a matching-period spend source is available.

Open **Durability & ROI** in the local Web App. Select 7, 30, 90 days or all history. Select a daily bar or date for model counters and quota snapshots. Use the reset chart’s range slider to zoom and hover the markers to see their source. **Export Drive HTML** keeps the charts and drill-down available offline. `GET /api/durability?days=7` returns schema version 2 and includes the optional pricing sidecar. Pass `days=all` for all available records. The newest day can change as sessions continue.

The macOS collector runs at login and on a 12-hour calendar by default. `kuota collector install --reports /path/to/reports` installs the self-contained binary under `~/.local/share/kuota/bin`. The report step skips complete exports written in the last six hours. On this Mac, the Reports directory is `~/Library/CloudStorage/GoogleDrive-huakun.shen@gmail.com/My Drive/projects/kuota/Reports/`.

- `quota-durability-data.json`
- `quota-durability-dashboard-latest.html`
- `daily/YYYY-MM-DD/usage-report.json` and `usage-report.html`, with new daily HTML links pointing to the selected day in `daily/YYYY-MM/report.html`
- `daily/index.html`

Refresh the archive with `kuota report --days 7 --daily-root /path/to/reports`. Add `--if-older-than 6h` to use the same freshness check. The archive date uses the machine timezone. Daily model rows include fresh and uncached input, cache reads and writes, output, reasoning, token records, and distinct sessions. Daily quota snapshots retain the last observation by pool and segment. Open the monthly HTML with its archive folders intact, or use the latest standalone HTML as a single file.

Read these existing files for the daily digest and mention their `generatedAt`. If a fresh measurement is needed, run `kuota collect --once --json --zero-token` before generating a report. The scheduled collector uses local Codex counters, file-based Claude quota or Claude Desktop history, and verified Antigravity `/usage`. It makes no inference requests and never starts a digest agent. Do not enable interactive login, Claude PTY fallback, or Keychain reads for the unattended job. The Antigravity probe is skipped after a version change until the slash command is reverified.

For the 23:30 digest, run `kuota drift --json` and summarize each weekly pool’s level, verdict, confidence, Sol-equivalent and Tier S+A changes against the baseline, and estimated idle-burn share. Say “baseline building” when fewer than two usable closed epochs exist. Use a warning or alert only when the drift result reports one. Record a manual observation with `kuota checkpoint --now --json`. `GET /api/checkpoints?since=30d` and `GET /api/drift` provide the same evidence in the Web App. Checkpoints are append-only at `~/Library/Application Support/kuota/history/capacity-checkpoints.jsonl`. An optional `ledgerSync.directory` writes content-free hourly rollups under `<directory>/<deviceId>/`; the default is `null`.

## Inspect session disk footprint

Open **Session Storage & Footprint** under **Durability & ROI**, then select **Full storage inventory** for the directory table. `GET /api/storage` and `kuota storage --json
kuota credits --json
kuota credits --since 90d --json` return the same inventory. It includes allocated blocks, logical bytes, file counts, and Codex session months. Worktree and support data are labeled alongside session files. A directly linked inventory root is labeled, and nested links or mounts are skipped. Hard-linked file blocks are counted once.

## Interpret the evidence

- `totals`, `daily`, and `models` describe local usage within the selected lookback. `freshInput` is uncached input plus cache writes, and mix share uses fresh input plus output. `uncachedInput` remains available as a component. Reasoning is already included in output.
- `windows` groups account quota samples by scope, pool, source, reset epoch, and segment. Pairing stops at the first reading at or above 99.5% used. `foreignBurnPoints` estimates account-wide quota movement during gaps with little local usage. `basisPoints` excludes that movement. Overlapping, stale, and unverified samples can leave a window unpaired.
- `tokensPer1Pct` and `projectedWeeklyTokens` report implied local capacity at the measured mix with at least 10 usable percentage points. Drift comparisons require at least 20 points. Warnings at 15% and alerts at 25% require Sol-equivalent and Tier S+A agreement across two scheduled observations with confidence of at least 0.5.
- `burnRatePctPerHour` is percentage points per hour over the observed interval. A positive `whitePaceDeltaPoints` is ahead of linear time pace at that observation.
- Other machines, clients, and accounts can contribute to the quota meter. Call out low confidence and missing Claude snapshots rather than converting them into zero usage. Keep raw logs and credentials local.

## Compare resets and capability

Open **Quota resets**, **Capability comparison**, or **Data sources** in the report. The offline HTML has the same plots and comparison as the Web App. Choose 7, 30, 90 days, or all history in the Web App to see earlier reset cycles.

- `resetTimelines` contains remaining percentages, idle-burn gaps, and reset markers by provider, pool, and source. Claude Desktop resets are timed from a provider API clock, a Claude Code notice, or the prior weekly clock when available. A partial reset retains the measured landing and the original clock. An isolated overlapping Codex reading appears as a marker and has no capacity estimate.
- Claude `fullEpoch` starts at an observed zero in a clean weekly epoch. Antigravity `fullEpoch` uses an inferred zero at the reset time minus seven days. `observedInterval` uses measured quota movement. Full-epoch estimates require a lookback that covers the start. Claude Code model counters use per-field maxima keyed by message ID across project and subagent transcripts, with request ID as a fallback.
- Antigravity Gemini models contribute to the Gemini pool. Claude and GPT models contribute to the Claude/GPT pool.
- `capabilityCatalog` identifies the v1 weights and the Artificial Analysis Intelligence Index v5.0.2 and Coding Agent Index v2.1 reference snapshot. Benchmark scores vary by reasoning setting and harness. `capability` compares fresh input and output across raw, known Tier S+A, and weighted Sol-equivalent totals. Unmapped models remain in raw totals. The modeled weights are separate from the benchmark scores and API prices.
- `sources` lists the configured local paths, parser methods, accepted sample counts, and latest observation times. Distinct local sources may overlap. Inspect source and account scope before interpreting quota movement across machines.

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
