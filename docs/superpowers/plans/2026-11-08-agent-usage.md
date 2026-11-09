# Local AI Agent Usage Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use `superpowers:executing-plans` to implement this plan task-by-task in the current session. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add a local-only, multi-agent session and usage dashboard for Codex, Claude Code, GitHub Copilot, and OpenCode.

**Architecture:** Add portable agent-usage contracts and aggregation to `@kuota/core`, and a new `@kuota/agent-usage` package for read-only source discovery, bounded parsing, deduplication, and a locked 91-day local store. Expose one versioned snapshot through CLI, local HTTP, and Tauri; replace the fake Usage and Projects data with that snapshot.

**Tech Stack:** TypeScript, Effect Schema, Bun/Vite Plus workspace, Node 24+ built-ins including `node:sqlite`, React 19, Tauri v2/Rust.

**Spec:** `docs/superpowers/specs/2026-11-08-agent-usage-design.md`

## Global Constraints

- Keep Kuota MIT; implement behavior independently and do not copy GPL-3.0-or-later source.
- Read only local agent usage records; never persist prompts, replies, tool content, credentials, absolute work paths, raw source rows, or full session IDs.
- Retain normalized usage and scan state for 91 days; never send it off device.
- Keep quota schemas, quota collection, and `status --json` unchanged.
- Unknown model prices remain unavailable; API-equivalent estimates must not be described as subscription bills.
- Source parsing is read-only, bounded, schema-validated, and isolated per provider.
- Desktop tracking is opt-in; the CLI `agents` command is an explicit local read.
- No new native dependency, network updater, login flow, daemon, or provider account API.

## Review Focus

- A partial final JSONL line or a log rewritten/truncated during scanning must not lose already-counted usage or repeatedly count the same response. Pin this in Task 2's cursor/store tests.
- Provider-controlled JSON strings and numeric values must not become prompt storage, path traversal, unsafe SQLite SQL, non-finite totals, or misleading cost. Pin allowlisted extraction and bounds in Tasks 1, 3, and 4.
- Simultaneous CLI, HTTP, and Tauri-triggered scans must not overwrite one another's cursor progress. Pin writer serialization and atomic recovery in Task 2.
- Missing files, malformed source rows, and unsupported OpenCode schemas must produce explicit per-source states, not fabricated zero usage or a failed whole snapshot. Pin in Tasks 3–5.
- Tracking disabled, clearing local data, and a disabled config file must not read agent logs or delete unrelated quota/config data. Pin in Tasks 5–6.

---

## File map

| Area | Files | Responsibility |
| --- | --- | --- |
| Core | `packages/core/src/agent-usage.ts`, `packages/core/src/index.ts` | Strict portable contracts and pure period/share aggregation |
| Reader package | `packages/agent-usage/package.json`, `packages/agent-usage/src/index.ts`, `src/paths.ts`, `src/jsonl-reader.ts`, `src/store.ts`, `src/service.ts`, `src/readers/{codex,claude,copilot,opencode}.ts`, `src/prices.ts` | Local source discovery, bounded readers, normalized records, cost attribution, locking and retention |
| Workspace | `vite.config.ts`, `packages/cli/package.json` | Source alias for tests and CLI dependency on the new package |
| CLI/server | `packages/cli/src/agent-usage-commands.ts`, `src/commands.ts`, `src/web-server.ts`, `src/history-service.ts` or `src/agent-usage-service.ts` | `kuota agents --json`, `/api/agents`, and explicit clear operation |
| Desktop | `apps/desktop/src-tauri/src/commands.rs`, `src/lib.rs`, `tests/commands_test.rs` | Tauri commands delegating to the same CLI contract |
| Config | `packages/providers/src/config.ts`, `packages/providers/src/config.test.ts` | Preserve optional `agentUsageEnabled` in `.kuota/config.json` without changing existing settings |
| UI | `packages/kunkun/src/app.tsx`, `src/router.tsx`, `src/dev-entry.tsx`, `src/components/views/usage-view.tsx`, `src/components/views/projects-view.tsx`, new focused view/chart tests | Enable/clear controls, Now, Trend, totals, models, projects, activity, and live refresh |
| Docs | `README.md`, `README.zh-CN.md`, `HANDOFF.md` | User-visible command/privacy docs and verified implementation status |

## Interfaces

### Core contract (Task 1)

Export these from `@kuota/core`:

```ts
type AgentProviderId = "codex" | "claude" | "copilot" | "opencode";
type AgentCostBasis = "api_estimate" | "reported" | "unavailable";
type AgentUsagePeriod = "today" | "week" | "month";
type AgentSourceState = "disabled" | "empty" | "ok" | "partial" | "unavailable" | "error";
interface AgentTokens {
  input: number; cacheWrite: number; cacheRead: number; output: number; reasoning: number;
}
interface AgentUsageTotals {
  tokens: AgentTokens; estimatedUsd: number | null; reportedUsd: number | null;
  unpricedRecords: number; recordCount: number;
}
interface AgentUsageShare {
  id: string; name: string; provider: AgentProviderId | null;
  sharePercent: number; totals: AgentUsageTotals;
}
interface AgentUsageSourceStatus {
  provider: AgentProviderId; state: AgentSourceState; checkedAt: string | null;
  errorCode: string | null; invalidRecords: number;
}
interface AgentUsageRecord {
  id: string; provider: AgentProviderId; occurredAt: string; sessionKey: string;
  model: string; project: string; tokens: AgentTokens; costUsd: number | null;
  costBasis: AgentCostBasis;
}
interface AgentLiveSession {
  id: string; provider: AgentProviderId; startedAt: string; lastActivityAt: string;
  model: string; project: string; tokens: AgentTokens; estimatedUsd: number | null;
  reportedUsd: number | null; unpricedRecords: number;
}
interface AgentPeriodSummary {
  fromAt: string; toAt: string; totals: AgentUsageTotals;
  providers: readonly AgentUsageShare[]; models: readonly AgentUsageShare[];
  projects: readonly AgentUsageShare[];
}
interface AgentUsageBucket {
  startAt: string; totals: AgentUsageTotals;
  providers: Readonly<Partial<Record<AgentProviderId, AgentUsageTotals>>>;
}
interface AgentUsageSummary {
  periods: Readonly<Record<AgentUsagePeriod, AgentPeriodSummary>>;
  days: readonly AgentUsageBucket[]; hours: readonly AgentUsageBucket[];
}
interface AgentUsageSnapshotV1 {
  schemaVersion: 1; generatedAt: string; trackingEnabled: boolean;
  sources: readonly AgentUsageSourceStatus[]; live: readonly AgentLiveSession[];
  periods: AgentUsageSummary["periods"];
  days: readonly AgentUsageBucket[]; hours: readonly AgentUsageBucket[];
  historyFrom: string | null;
}
function summarizeAgentUsage(records: readonly AgentUsageRecord[], now: Date): AgentUsageSummary;
```

All boundary schemas reject unknown keys, unsafe token counts, invalid timestamps, overlong IDs/names, invalid provider IDs, and negative/non-finite costs. Project labels are sanitized basenames; stable local IDs are hashes. Totals keep estimated and reported dollars separate, count unpriced records, and never mix unknown prices with zero cost. Periods are today, the trailing seven local calendar days, and the trailing 30 local calendar days; buckets are local-time aligned.

### Reader and service contract (Tasks 2–5)

```ts
interface AgentUsageServiceOptions {
  homeDirectory: string;
  dataDirectory: string;
  now?: () => Date;
  enabled: boolean;
}
interface AgentUsageParserStateV1 {
  sessionKey: string | null; rootSessionKey: string | null; project: string; model: string;
  turnOpen: boolean; startedAt: string | null; lastActivityAt: string | null;
  sawUsageRecords: boolean; fast: boolean; previousTotals: AgentTokens | null;
  modelTotals: readonly { model: string; tokens: AgentTokens }[];
  pendingIds: readonly string[]; activeSessions: readonly AgentLiveSession[];
  tailRowIds: readonly number[];
}
interface AgentUsageCursorV1 {
  sourceKey: string; provider: AgentProviderId; identity: string; offset: number;
  modifiedAt: string | null; fingerprint: string; discardingOversize: boolean;
  parserState: AgentUsageParserStateV1;
}
interface AgentUsageArchiveV1 {
  schemaVersion: 1; updatedAt: string; records: readonly AgentUsageRecord[];
  cursors: readonly AgentUsageCursorV1[];
}
interface AgentUsageStore {
  load(): Promise<AgentUsageArchiveV1>;
  transact(update: (current: AgentUsageArchiveV1) => Promise<AgentUsageArchiveV1>): Promise<AgentUsageArchiveV1>;
  clear(): Promise<void>;
}
interface AgentUsageService {
  read(): Promise<AgentUsageSnapshotV1>;
  clear(): Promise<void>;
}
function createAgentUsageService(options: AgentUsageServiceOptions): AgentUsageService;
```

Readers accept explicit roots and return only validated `AgentUsageRecord`, live-turn transitions, and source status. The persisted archive shape is `{ schemaVersion: 1, updatedAt, records, cursors }`; `AgentUsageCursorV1` and `AgentUsageParserStateV1` belong to `@kuota/agent-usage`, not portable core. They contain only provider, hashed canonical file key, file identity, byte offset/rowid, modified time, stable fingerprint, and allowlisted parser state (hashed IDs, model, project basename, counters, turn state). The service serializes archive updates across processes, deduplicates records, prunes beyond 91 days, and computes the snapshot from the validated archive. `clear()` removes only the agent-usage state. Default paths live under `~/.kuota/agent-usage`; tests always pass temporary directories.

### External envelopes (Task 5)

`kuota agents --json`, Tauri `get_agent_usage`, and `GET /api/agents` return `{ schemaVersion: 1, generatedAt, snapshot }`. A source failure stays in `snapshot.sources`; malformed top-level state returns a sanitized `AGENT_USAGE_UNAVAILABLE` envelope. `POST /api/agents/clear` and Tauri `clear_agent_usage` clear only this store. `status --json` remains byte-shape compatible.

## Tasks

### Task 1: Core agent-usage contract and pure summaries

**Files:**
- Create: `packages/core/src/agent-usage.ts`
- Create: `packages/core/src/agent-usage.test.ts`
- Modify: `packages/core/src/index.ts`

**Interfaces:** Defines and exports the `Agent*` schemas/types above, plus `summarizeAgentUsage(records, now)` for today/week/month totals, token-based provider/model/project shares, and chart buckets. Each share includes `sharePercent` based on total tokens.

- [x] **Step 1: Write failing schema and aggregation tests.** Assert invalid provider, unknown field, negative/fractional/unsafe tokens, bad ISO date, unsafe project label, and negative/infinite cost are rejected. Assert one valid record appears exactly once in the appropriate local-day/week/month totals and hourly/daily bucket; an unknown-priced-only period has `estimatedUsd: null`, `reportedUsd: null`, and `unpricedRecords: 1` rather than a fake `$0`.
- [x] **Step 2: Run the focused core test and confirm it fails** because the contract and summarizer are not exported.
- [x] **Step 3: Implement the schemas and pure summarizer** in `agent-usage.ts`; use injected `now` and local calendar boundaries, clamp no invalid values into fake zeros, and derive the exported types from Effect Schema.
- [x] **Step 4: Run `bun run test -- packages/core/src/agent-usage.test.ts`** and confirm the focused contract/aggregation cases pass.
- [x] **Step 5: Run `bun run typecheck`** to prove downstream type exports compile.
- [x] **Step 6: Commit the verified core contract** with `feat(core): add local agent usage contracts and summaries`.

### Task 2: Bounded JSONL reader and concurrent local store

**Files:**
- Create: `packages/agent-usage/package.json`
- Create: `packages/agent-usage/src/index.ts`
- Create: `packages/agent-usage/src/jsonl-reader.ts`
- Create: `packages/agent-usage/src/store.ts`
- Create: `packages/agent-usage/src/jsonl-reader.test.ts`
- Create: `packages/agent-usage/src/store.test.ts`
- Modify: `vite.config.ts`
- Modify: `bun.lock` (register the new workspace package; no third-party dependency version change)

**Interfaces:** Exports a bounded complete-line reader and validated `AgentUsageStore` operations `load`, lock-held `transact`, and `clear`; stores only normalized records, one-way file/session keys, offsets/rowids, and minimal parse state.

- [x] **Step 1: Write failing tests** for complete lines, a carried partial tail, a line over the configured bound, malformed JSON, no raw text in stored JSON, strict disk decoding, deduplication by record ID, stale-lock recovery, two concurrent transactions preserving both updates, atomic replacement, clear scope, and 91-day record/cursor retention.
- [x] **Step 2: Run the package tests and confirm failures** on missing reader/store behavior.
- [x] **Step 3: Implement the package and reader/store** with private file permissions, an exclusive lock, bounded lock wait, temp-file write + atomic rename, strict schema validation, and recoverable cursors.
- [x] **Step 4: Run `bun run test -- packages/agent-usage/src/jsonl-reader.test.ts packages/agent-usage/src/store.test.ts`** and confirm all invariants pass.
- [x] **Step 5: Add the root Vite alias for `@kuota/agent-usage`** and verify `bun run typecheck` recognizes the new package.
- [x] **Step 6: Commit the verified store and reader** with `feat(agent-usage): add bounded local archive and JSONL reader`.

### Task 3: Codex and Claude Code JSONL readers

**Files:**
- Create: `packages/agent-usage/src/readers/codex.ts`
- Create: `packages/agent-usage/src/readers/claude.ts`
- Create: `packages/agent-usage/src/readers/jsonl-readers.test.ts`
- Modify: `packages/agent-usage/src/index.ts`

**Interfaces:** `readCodexLine(line, state, now)` and `readClaudeLine(line, state, now)` return normalized entries and turn transitions; no API accepts raw lines outside the reader boundary.

- [x] **Step 1: Write failing fixtures** for Codex session metadata/model context, task start/complete/abort, per-response `token_usage_record`, cumulative `token_count` deltas, repeated response IDs, nested subagent/root association, Claude user prompts, assistant token usage, streamed duplicate updates, tool results, and end-turn/interruption cases.
- [x] **Step 2: Run focused reader tests and confirm they fail** on unimplemented event handling.
- [x] **Step 3: Implement allowlisted Codex/Claude parsing**; validate strings/numbers at extraction, retain only project basenames and hashed identities, and ignore all prompt/reply/tool content.
- [x] **Step 4: Run the focused JSONL-reader tests** and verify the serialized outputs contain no fixture prompt/reply text.
- [x] **Step 5: Run package typecheck/build** before adding more source formats.
- [x] **Step 6: Commit the verified Codex and Claude readers** with `feat(agent-usage): read Codex and Claude usage logs`.

### Task 4: Copilot event reader and read-only OpenCode SQLite reader

**Files:**
- Create: `packages/agent-usage/src/readers/copilot.ts`
- Create: `packages/agent-usage/src/readers/opencode.ts`
- Create: `packages/agent-usage/src/readers/sqlite.ts`
- Create: `packages/agent-usage/src/readers/sqlite-readers.test.ts`
- Modify: `packages/agent-usage/src/index.ts`

**Interfaces:** `readCopilotLine(...)` and `readOpenCodeRows(...)` emit the same normalized entries/turn states as Task 3. `sqlite.ts` opens the database read-only and returns only selected scalar/JSON fields. No dependency is added.

- [x] **Step 1: Fetch current Node documentation with `ctx7` for `node:sqlite` read-only `DatabaseSync`, prepared statements, and close behavior**; confirm support in the project's Node 24+ runtime and the installed Bun runtime before implementation.
- [x] **Step 2: Write failing fixtures** for allowlisted Copilot start/turn/checkpoint/shutdown events, rejection of workspace JSONL, OpenCode v1/v2 table shapes, only selected JSON fields, incomplete/re-written assistant rows, reported cost, unsupported schema, missing database, and read-only open (write attempt rejected).
- [x] **Step 3: Run the focused SQLite-reader tests and confirm they fail** for the missing readers.
- [x] **Step 4: Implement Copilot/OpenCode readers** using validated SQL structure and parameterized values; never read message text, tool parts, or error strings.
- [x] **Step 5: Run focused SQLite-reader tests and package build**. If the runtime proof fails, stop and report the concrete compatibility gap; do not add a native dependency.
- [x] **Step 6: Commit the verified Copilot and OpenCode readers** with `feat(agent-usage): read Copilot and OpenCode usage`.

### Task 5: Source discovery, pricing, orchestration, CLI, HTTP, Tauri, and enable config

**Files:**
- Create: `packages/agent-usage/src/paths.ts`
- Create: `packages/agent-usage/src/prices.ts`
- Create: `packages/agent-usage/src/service.ts`
- Create: `packages/agent-usage/src/service.test.ts`
- Create: `packages/cli/src/agent-usage-commands.ts`
- Create: `packages/cli/src/agent-usage-commands.test.ts`
- Modify: `packages/agent-usage/src/index.ts`, `packages/cli/src/commands.ts`, `packages/cli/src/web-server.ts`, `packages/cli/package.json`, `packages/providers/src/config.ts`, `packages/providers/src/config.test.ts`, `apps/desktop/src-tauri/src/commands.rs`, `apps/desktop/src-tauri/src/lib.rs`, `apps/desktop/src-tauri/tests/commands_test.rs`

**Interfaces:** `createAgentUsageService(options)` conforms to the service contract above. Add CLI `agents [--json] [--clear]`; add `GET /api/agents`, `POST /api/agents/clear`; add Tauri `get_agent_usage` and `clear_agent_usage`. Preserve `agentUsageEnabled?: boolean` when reading/writing the existing config.

- [x] **Step 1: Write failing tests** for default/override path discovery, four-source failure isolation, enabled=false causing no source reads, working/open turn close after idle, duplicate and restart-safe records, current table pricing versus unknown model, reported versus estimated cost, config round-trip preserving unrelated fields, CLI JSON envelope/clear, local HTTP method behavior, and Tauri command registration/argument forwarding.
- [x] **Step 2: Run focused service/config/CLI tests and confirm they fail** on missing integrations.
- [x] **Step 3: Implement source path discovery and pricing** using documented local paths and an explicit bundled table from official pricing facts; do not fetch prices or source data over the network.
- [x] **Step 4: Implement the orchestrator and store lifecycle**: scan only when enabled, use per-source status, deduplicate and update cursors atomically, apply 91-day retention, and expose `clear()` for only the agent store.
- [x] **Step 5: Implement CLI, HTTP, and Tauri adapters** over the one service; validate HTTP methods and do not alter quota/status envelopes.
- [x] **Step 6: Run the focused service/config/CLI tests and `cargo test --manifest-path apps/desktop/src-tauri/Cargo.toml --test commands_test`**; confirm all new and existing command contracts pass.
- [x] **Step 7: Commit the verified local service and adapters** with `feat(cli): expose local agent usage snapshots`.

### Task 6: Real Usage and Projects dashboard with live refresh

**Files:**
- Create: `packages/kunkun/src/components/charts/agent-usage-trend.tsx`
- Create: `packages/kunkun/src/components/charts/agent-usage-trend.test.tsx`
- Create: `packages/kunkun/src/components/views/usage-view.test.tsx`
- Create: `packages/kunkun/src/components/views/projects-view.test.tsx`
- Modify: `packages/kunkun/src/app.tsx`, `packages/kunkun/src/router.tsx`, `packages/kunkun/src/dev-entry.tsx`, `packages/kunkun/src/components/views/usage-view.tsx`, `packages/kunkun/src/components/views/projects-view.tsx`

**Interfaces:** Add optional typed `agentUsage`, `agentUsageEnabled`, `onAgentUsageRefresh`, `onAgentUsageEnable`, and `onAgentUsageClear` props/context; `UsageView` and `ProjectsView` render only supplied data and explicit disabled/unavailable states.

- [x] **Step 1: Write failing component tests** for disabled tracking without invoking data refresh, accessible enable/clear actions, two live rows plus a count badge, elapsed-time display, provider/model/project/tokens, API estimate versus reported cost labels, unknown-price handling, period changes, empty trend, and real project sorting with no fabricated values.
- [x] **Step 2: Run focused UI tests and confirm they fail** against existing fixed demo values and missing props.
- [x] **Step 3: Implement the Now and Trend cards** using typed snapshot buckets; update totals, model breakdown, and ActivityTerrain data from the same snapshot; retain responsive layout and reduced-motion/accessibility behavior.
- [x] **Step 4: Replace the fixed project rows with data-backed shares** and add the first-use opt-in/clear control. Persist `agentUsageEnabled` via the existing Tauri config or `/api/config` path.
- [x] **Step 5: Wire snapshot loading and refresh** through `DevApp`/router. Poll only while Usage is visible; update elapsed time locally between reads and use a slower read cadence when idle.
- [x] **Step 6: Run focused UI tests and `bun run typecheck`**; confirm the production dashboard contains no fixed session or token/cost fixtures.
- [x] **Step 7: Commit the verified dashboard** with `feat(kunkun): show local agent sessions and usage` (`d75121a`).

### Task 7: Documentation, handoff, package proof, and independent review

**Files:**
- Modify: `README.md`, `README.zh-CN.md`, `HANDOFF.md`
- Modify any package/release files required by the actual `build:release` result; do not create a new public API unless the bundler requires it.

- [x] **Step 1: Document** `kuota agents --json`, opt-in behavior, local 91-day retention, supported source paths, cost semantics, clear-data action, and the fact that no prompt/tool content is retained or uploaded.
- [x] **Step 2: Update `HANDOFF.md`** with the verified package, source support, data boundaries, and actual verification; remove only statements made stale by this implementation.
- [x] **Step 3: Run focused tests, then `bun run typecheck`, `bun run build`, `bun run build:release`, `cargo test --manifest-path apps/desktop/src-tauri/Cargo.toml --test commands_test`, and `git diff --check`**. Report any unavailable or failed command accurately.
- [x] **Step 4: Inspect generated release artifacts and the final diff**; confirm no source logs, secrets, or fixture prompts entered generated files or docs.
- [x] **Step 5: Commit the verified docs and handoff** with `docs(kuota): document local agent usage and privacy`.
- [x] **Step 6: Request one independent `gpt-6.1-sol` code review** focused on trust boundaries, storage races/retention, provider parsing, cost labeling, CLI/Tauri parity, and accessibility. Fix confirmed findings with a failing test first, rerun the affected proof and full suite, then commit the fixes.
- [x] **Step 7: Update the model-routing ledger** with the verified design-review and implementation-review outcomes, keeping token counts unknown unless the tool reports them.

## Execution

The owner specified Luna as orchestrator and implementer, so execute this plan natively in the current session. The independent `gpt-6.1-sol` gates are design review (already passed) and final code review. Do not delegate implementation tasks.
