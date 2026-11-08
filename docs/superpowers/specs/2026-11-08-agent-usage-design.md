# Local AI Agent Usage and Session Monitoring

- **Status:** Approved by owner; implementation in progress; `gpt-6.1-sol` design review found no blocking questions
- **Date:** 2026-11-08
- **Product:** Kuota desktop, local CLI, and local web dashboard
- **Reference inspected:** `../others/vorssaint-utils/Sources/Vorssaint/Services/AgentUsage/` and `UI/Notch/`
- **License decision:** Keep Kuota MIT. Reimplement the useful behavior from public log formats; do not copy GPL-3.0-or-later source into Kuota.

## Intent

Show what local coding agents are doing and how much model usage they produce. The user should be able to see active sessions like the reference screenshot, then inspect real token, model, project, and time-period totals in Kuota. Cost is an API-equivalent estimate unless the source reports an actual amount; it is never presented as a subscription bill.

The owner selected a multi-agent behavior port while keeping Kuota MIT, and explicitly approved saving privacy-minimized usage history and scan cursors on this device.

## Existing behavior

- `@kuota/core` owns quota contracts, normalization, quota history, and forecasting.
- `@kuota/providers` reads quota through Codex app-server, Claude OAuth usage, and Antigravity CLI. It does not read agent conversation logs.
- The desktop invokes the CLI from Tauri commands. The local web server exposes quota and quota-history endpoints.
- `UsageView` contains fixed demo token and price totals. `ProjectsView` contains fixed demo project allocations. Neither receives locally observed agent activity.
- No session reader, agent-usage persistence, or live-session UI exists in the current data path.

## Goals

1. Read local usage from Codex, Claude Code, GitHub Copilot, and OpenCode using their local session logs or database.
2. Detect active turns and report provider, elapsed time, model, project label, output tokens, and known cost data.
3. Provide today, week, and month totals, hourly/daily trends, model and project breakdowns, and a 13-week activity view.
4. Keep the whole pipeline local. Persist only normalized usage facts and scan progress for up to 91 days.
5. Replace the fabricated values in Usage and Projects with observed values and clear unavailable/unpriced states.
6. Preserve the existing quota schemas, quota collectors, and `status --json` output.

## Non-goals

- Copying source code from Vorssaint or changing Kuota's MIT license.
- Reading prompts, assistant replies, tool arguments/results, credentials, or raw provider logs into Kuota's persistent store.
- Sending usage, project names, session identifiers, or device information over the network.
- Launching agents, logging in, refreshing credentials, querying new account APIs, or changing vendor account state.
- Rebuilding the macOS Notch UI, Codex account/profile management, or a provider quota subsystem. Kuota already owns quota limits and reset displays.
- Spending budgets, session-finished notifications, or configurable card ordering in this slice. These can be considered after the local usage baseline exists.

## Approaches considered

| Approach | Trade-off | Decision |
| --- | --- | --- |
| Codex-only, clean implementation | Fastest path to the screenshot, but leaves the existing multi-provider product without a unified agent view. | Not selected |
| Multi-agent behavior implementation, keep MIT | Adds readers and a real usage data path for all four agents, but needs a bounded local archive and source-specific parsing. | **Selected**; it best matches the requested wider AI-agent feature while preserving Kuota's license. |
| Port Vorssaint's implementation | Closest code-level match, but the inspected source is GPL-3.0-or-later and Kuota is MIT; distributing the integrated derivative would require a licensing change and GPL obligations. | Not selected |

## Architecture

Keep agent activity separate from quota observations:

```mermaid
flowchart LR
  Sources["Local agent logs / OpenCode SQLite"] --> Reader["@kuota/agent-usage: bounded readers, dedupe, local archive"]
  Reader --> Contract["@kuota/core: typed AgentUsageSnapshot contract"]
  CLI["@kuota/cli: agents --json"] --> Reader
  Web["Local web server: /api/agents"] --> Reader
  Tauri["Tauri command: get_agent_usage"] --> CLI
  UI["UsageView / ProjectsView"] --> Contract
  CLI --> UI
  Web --> UI
  Tauri --> UI
```

- Add `@kuota/agent-usage` for Node-side discovery, bounded source readers, incremental parsing, deduplication, and the local agent-usage store. It depends on `@kuota/core`; it does not depend on React, Tauri, or quota provider internals.
- Add portable schemas and snapshot types to `@kuota/core`. Keep provider/source I/O and disk paths out of core.
- Keep the existing quota journal and quota contracts unchanged. Agent response records have different keys and lifetimes from quota-window observations, so they get their own validated local store rather than being forced into `QuotaHistoryEventV1`.
- Add `kuota agents --json`, a local `/api/agents` endpoint, and a Tauri `get_agent_usage` command that returns the same versioned envelope. Source failures are per-provider and sanitized; one broken source does not suppress the others.
- Pass the typed snapshot through `DevApp` and router context. Use the existing `/usage` route for live sessions, spend, trend, model shares, and activity; use `/projects` for real project totals. Do not add another route just for the live-session card.

## Data contract and meaning

`AgentUsageSnapshot` is independent of `QuotaSnapshot` and contains:

- schema version and snapshot timestamp;
- one source status per provider, distinguishing readable/no data, unavailable, partial, and error;
- active sessions with opaque local IDs, start/last-activity time, provider, model, project basename, token totals, and a cost value with an explicit basis;
- period totals, provider/model/project shares, and chart buckets for hourly/daily trends;
- the observed-history start date and unpriced-record count.

Token categories are input, cache-write, cache-read, and output; reasoning is retained only when a source reports it separately. `outputTokens` is the screenshot's “written” count. When a source reports cumulative totals instead of per-response usage, the reader records validated nonnegative deltas and deduplicates each checkpoint.

Cost basis is a closed union such as `api_estimate`, `reported`, or `unavailable`. `api_estimate` uses a bundled, source-documented price table and is labeled as an API-equivalent value; an unknown model stays unpriced instead of inheriting a misleading sibling model's rate. OpenCode's reported cost remains distinct from a derived estimate. Existing subscription quota percentages stay in their current quota views.

## Sources and reading rules

- **Codex:** default `~/.codex/sessions` and `archived_sessions`, plus `CODEX_HOME` when set. Read known session metadata, turn boundaries, model context, and token-usage records. Associate Codex subagent usage with its root turn when the log identifies that relationship.
- **Claude Code:** default `~/.claude/projects` JSONL session logs. Count assistant usage records and distinguish a user prompt from tool output when determining turn state.
- **GitHub Copilot:** the fixed per-session `events.jsonl` files under the local Copilot session-state directory. Read only allowlisted structural event types and usage counters; never walk or parse workspace files.
- **OpenCode:** its local SQLite database, opened read-only. Select only the columns/JSON fields required for session IDs, role/state, model, token counters, reported cost, timestamps, and working-directory basename. Never materialize message text or tool parts.
- Resolve platform data roots using the current user's home and the agents' documented environment overrides. A configured source path is never accepted from untrusted API input.
- Parse allowlisted structures only. Bound line, database result, and stored-state sizes; skip malformed or oversized entries, report a sanitized count, and continue other providers. A missing source is not an error and never becomes a fabricated zero-usage record.
- Treat a session as active only while its source indicates an open turn and recent activity is within the idle window. Stale open turns discovered after restart are settled by timestamps rather than shown forever.

## Persistence, consent, and privacy

- Agent tracking is **off until enabled** from Usage. A direct CLI `agents` command is an explicit local read. The enabled state is local configuration; turning tracking off stops reads. Provide a local clear-data action that removes only Kuota's agent-usage store.
- Store normalized response/checkpoint records, scan cursors, and the minimal parser state needed to resume. Retain 91 days, matching the 13-week activity view. Prune older records during a successful scan.
- Persist no prompt/reply/tool text, raw log line, raw SQLite JSON payload, credentials, account email, absolute working-directory path, or full session ID. Project labels are basenames only; internal session/file keys are one-way hashes. SQLite is opened read-only.
- Apply strict schema validation at disk and IPC boundaries. Use exclusive writer coordination and atomic durable updates so concurrent desktop, CLI, and local-web reads cannot lose cursor progress or duplicate usage. A crash or truncated final write must be recoverable without corrupting prior valid records.
- No price-list download, telemetry upload, sync, background daemon, or network call is added. Unknown or unsupported source formats stay visibly unavailable until a compatible parser is implemented.

## UI behavior

- **Now:** live sessions first, a working indicator, agent/provider icon, project and model, elapsed time, output tokens, and cost when known. If there are more rows than fit, show the first rows plus an accessible count badge; expanding reveals all sessions.
- **Trend:** stacked hourly bars for today and daily bars for week/month, with a labeled total and a clear empty state. A provider legend filters the chart.
- **Spend/value:** separate actual reported cost and API-equivalent estimates; show unpriced usage rather than hiding it. A concise notice explains subscription/API value semantics.
- **Models and projects:** data-backed shares, with counts/tokens as the fallback comparison whenever some model prices are unknown. Projects display basenames only.
- **Activity:** a 13-week heatmap based on locally observed agent usage.
- **Refresh:** collect on page open and explicit refresh; while Usage is visible, update active sessions periodically with a slower cadence when idle. Elapsed timers update locally between reads. Do not start a permanent polling service.
- When tracking is off or files are unreadable, show a clear enable/unavailable state; do not use mock provider activity in the real dashboard.

## Acceptance and proof

Before implementation is complete, the independent implementation plan should include focused fixtures for:

- Codex `task_started`/`task_complete`, response-level usage, cumulative-token deltas, duplicate IDs, subagent association, and malformed records;
- Claude prompts versus tool results, duplicate/streamed response updates, and turn completion;
- Copilot allowlisted events and exclusion of nested workspace files;
- OpenCode read-only query behavior, database updates to an unfinished response, model/token/cost extraction, and unsupported schema handling;
- append/resume, partial final line, truncation/replacement, bounded oversized input, concurrent reads/writes, retention, and clear-data scope;
- absent source versus parser error, unknown model pricing, reported versus estimated cost, and no raw text in persisted data/API responses;
- consistent CLI, local HTTP, and Tauri envelopes and UI empty/live states.

Minimum implementation proof: typecheck/build for all touched packages, focused tests for parser/store and route data flow, `git diff --check`, and a read-only local smoke against the user's available session paths that reports only aggregate counts/status. Do not print session JSON or credentials. No live provider quota probe is needed.

## Decisions already made

- Keep Kuota MIT and reimplement behavior rather than copy GPL source.
- Support Codex, Claude Code, OpenCode, and GitHub Copilot local sources.
- Allow a local, privacy-minimized archive and scan cursors; retain 91 days.
- No raw conversation content or network transmission.
- Keep quota limits, account APIs, and existing JSON schema unchanged.

## Builder calls

- The builder may settle exact schema field names, the small bundled model-price table, platform path details from official source documentation, and UI spacing within the reference style.
- Do not relax local-only storage, retention, content exclusion, per-provider failure isolation, or the MIT licensing decision without a new owner decision.
- If a runtime cannot open the OpenCode database read-only, or an agent log format cannot be identified safely, report that source as unsupported rather than adding an unapproved native dependency or parsing message content.
