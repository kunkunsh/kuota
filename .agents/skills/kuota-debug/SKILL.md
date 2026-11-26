---
name: kuota-debug
description: Diagnosing and resolving Kuota standalone CLI, Desktop, SPA, and Kunkun plugin quota/pacing issues (K-1..K-7, P-1..P-10, D1..D8).
---

# Kuota Debug Guide

Every known user-facing issue in Kuota (`@kuota/core`, `@kuota/providers`, `@kuota/cli`, `@kuota/kunkun`, `apps/desktop`) and its integration surface, with symptom, root cause, read-only check command, fix, and Owner decision status.

---

## Core & Pace Issues (K-1 .. K-7)

### K-1: White Pace Bar wrong on Codex 7d `<24h` remaining or Antigravity buckets

- **Symptom**: Codex `secondary` (7-day) window or Antigravity `gemini.*` / `claude-gpt.*` windows place the white ideal-pace tick at 50% instead of ~7% near the end of the cycle.
- **Cause**: `QuotaWindow` lacked `windowSeconds`; `resolveIdealPace` guessed duration from `windowId` strings and `remainingMs`, misclassifying `secondary` with `<24h` left as a 24h window.
- **Read-only check**:
  ```sh
  bun run cli -- status --json | jq '.providers[] | {provider, windows: [.windows[] | {windowId, windowSeconds, durationSource, cadence, scope}]}'
  ```
- **Fix**: Populate `windowSeconds`, `durationSource`, `cadence`, `scope` in `@kuota/core` & `@kuota/providers` (`windowDurationMins * 60` for Codex, catalog seconds for Claude/Antigravity/OpenCode Go/MiMo) and compute pace via `windowPace()`.
- **Owner decision needed**: No.

### K-2: Ambiguous `"ahead"` / `"behind"` pace wording

- **Symptom**: `"ahead"` meant both "burning faster than pace" (code comment) and "more remaining than ideal" (UI badge).
- **Cause**: Conflicting terminology across `calculatePace`, `resolveIdealPace`, and `PacedProgress`.
- **Read-only check**:
  ```sh
  rg -n "ahead|behind" packages/core/src packages/kunkun/src
  ```
- **Fix**: Standardize on `exhausted / too_fast / fast / on_pace / under / just_reset / idle / unknown` (`formatPaceStatusLabel` & `formatPaceDeltaLabel`), measuring `Δ = u - e` (positive = burning faster than pace).
- **Owner decision needed**: No.

### K-3: Rolled-over / expired readings displayed as severe overspend

- **Symptom**: When `resetAt <= now`, UI showed "100% ideal used / behind".
- **Cause**: `resolveIdealPace` treated `resetAt <= now` as active overspend instead of rolled over.
- **Read-only check**:
  ```sh
  bun run --cwd packages/core test -- src/metrics/pace.test.ts
  ```
- **Fix**: `windowPace` sets `freshness = "rolled"`, `resolveIdealPace` returns `null`, and `aggregateQuota` excludes rolled-over windows with `reason: "rolled_over"`.
- **Owner decision needed**: No.

### K-4: macOS Keychain lookup for `"Claude Code-credentials"` vs `HANDOFF.md`

- **Symptom**: On macOS, `readClaude` executed `security find-generic-password -s "Claude Code-credentials"` automatically despite `HANDOFF.md` §5 prohibiting unapproved Keychain reads.
- **Cause**: Legacy Keychain fallback triggered OS authorization dialogs without explicit user approval.
- **Read-only check**:
  ```sh
  rg -n "find-generic-password" packages/providers/src/claude packages/providers/src/adapter.ts
  ```
- **Fix**: Owner (`e1049`) approved zero-Keychain priority chain: (1) explicit token / `<CLAUDE_CONFIG_DIR>/.credentials.json` (with Fable window support), (2) optional `claudeCliFallbackEnabled` PTY `/usage` probe, (3) Vorssaint `plan-usage-history.json` 5h/7d transition inference (`claude-desktop-history`). `defineHttpProvider` and `readClaude` never call `security` by default.
- **Owner decision needed**: Resolved by **e1049** (Zero Keychain by default).

### K-5: React Rules of Hooks violation in `OverviewView` / `IslandView`

- **Symptom**: `"Rendered fewer hooks than expected"` risk when render branches change.
- **Cause**: `React.useState` / `React.useEffect` were wrapped inside `try { ... } catch` blocks.
- **Read-only check**:
  ```sh
  rg -n "try\s*\{[\s\S]{0,80}use(State|Effect)" packages/kunkun/src
  ```
- **Fix**: Move all hooks unconditionally to top level of components and render via `renderToStaticMarkup` in tests.
- **Owner decision needed**: No.

### K-6: Overly permissive Tauri desktop CSP

- **Symptom**: `tauri.conf.json` permitted `script-src https://cdn.tailwindcss.com` and `connect-src https://*`.
- **Cause**: Legacy prototyping CSP left in place after Tailwind was bundled locally.
- **Read-only check**:
  ```sh
  jq '.app.security.csp' apps/desktop/src-tauri/tauri.conf.json
  ```
- **Fix**: Remove `https://cdn.tailwindcss.com` and `https://*` from `apps/desktop/src-tauri/tauri.conf.json`.
- **Owner decision needed**: No.

### K-7: Divergent formatting helpers duplicated across views

- **Symptom**: `formatRemainingDuration`, `formatResetDate`, `sortWindowsForDisplay`, `formatWindowLabel` drifted between `overview-view.tsx` and `menu-bar-popover-view.tsx`.
- **Cause**: Copy-pasted local helpers in view files.
- **Read-only check**:
  ```sh
  rg -n "function (formatRemainingDuration|formatResetDate|sortWindowsForDisplay|formatWindowLabel)" packages/
  ```
- **Fix**: Consolidated into `@kuota/core` (`packages/core/src/format.ts`).
- **Owner decision needed**: No.

---

## Provider & Runtime Issues (D2, Binary PATH, Keychain Storm)

### Sync `execSync('security')` storm across 9 unconfigured HTTP providers (Neon D2)

- **Symptom**: `kuota status` or `/api/status` stalls on macOS or triggers Keychain prompt storms even when no HTTP API keys are configured.
- **Cause**: `defineHttpProvider` unconditionally called `readKeychainPasswordSync(options.id)` for every HTTP provider.
- **Read-only check**:
  ```sh
  rg -n "readKeychainPasswordSync" packages/providers/src/adapter.ts
  ```
- **Fix**: `defineHttpProvider` checks `ctx.apiKey -> env -> config.keys` and never auto-probes OS Keychain in background (`ctx.readKeychain === true` only when explicitly requested).
- **Owner decision needed**: No.

### Multi-Account Isolation (`CODEX_HOME`, `CLAUDE_CONFIG_DIR`, Antigravity Snapshots)

- **Symptom**: Managing multiple Codex/Claude/Antigravity subscriptions requires inspecting each account individually as well as pooled remaining/pace (`Pool` vs `Per-Account`).
- **Cause**: Single default home directories (`~/.codex`, `~/.claude`) only surface one profile.
- **Read-only check**:
  ```sh
  bun run cli -- aggregate --json | jq '{members: [.aggregate.members[] | {providerId, accountId, accountLabel, weight, remaining}]}'
  ```
- **Fix**: Provision isolated account dirs in `~/.kuota/accounts/<provider>/<id>` via `Connections -> Manage Accounts` or `~/.kuota/config.json` `accounts[]`; `aggregateQuota` and `aggregateProviderPool` compute per-provider and total pools linearly by `monthlyPriceUsd`.
- **Owner decision needed**: No.

### `agy` / `codex` not found under GUI/Tauri restricted `PATH`

- **Symptom**: `BINARY_NOT_FOUND` for Antigravity (`agy`) or Codex (`codex`) when launched from Finder/Tauri.
- **Cause**: macOS GUI apps inherit minimal `/usr/bin:/bin`, missing `~/.local/bin` and `/opt/homebrew/bin`.
- **Read-only check**:
  ```sh
  ls -l ~/.local/bin/agy ~/.local/bin/codex /opt/homebrew/bin/codex 2>/dev/null || true
  ```
- **Fix**: `readAntigravity` and `requestCodexRateLimits` append `~/.local/bin`, `/opt/homebrew/bin`, `/opt/homebrew/sbin`, `/usr/local/bin` to spawned `PATH`.
- **Owner decision needed**: No.

### Silent `mockSnapshots` fallback masking `/api/status` errors (Neon D5)

- **Symptom**: SPA showed fake Claude 45% / Codex 61% / Antigravity 50% when `/api/status` failed or returned empty.
- **Cause**: `dev-entry.tsx` fell back silently to `mockSnapshots` on error.
- **Read-only check**:
  ```sh
  rg -n "mockSnapshots" packages/kunkun/src/dev-entry.tsx
  ```
- **Fix**: Surface an honest diagnostic alert banner (`statusError`) with a Retry action; reserve `?demo=normal|fast|exhausted|degraded` strictly for explicit demo/preview URLs.
- **Owner decision needed**: No.

---

## Kunkun Plugin & Menu Bar Integration Issues (P-1 .. P-10, D1..D8)

| ID                | Symptom                                                           | Cause                                                                                                             | Read-only Check                                                                                    | Fix                                                                                     | Owner Decision?                                |
| ----------------- | ----------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------- | ---------------------------------------------- |
| **P-1 / D1 / D2** | Antigravity unavailable & Claude needs login in Kunkun plugin     | Deno broker `run: []` blocks `agy` / `codex` / `security`; `host.quota.read` rejects `context.kind === "sidecar"` | Inspect `extensions-optional/kuota/src/sidecar.ts` & `packages/extension-host/src/host-service.ts` | Host `usage-quota` performs privileged reads; allow declared `quota:read` sidecar reads | **Yes (D2, D3)** for Host Claude OAuth & `agy` |
| **P-2 / D5**      | Yesterday's numbers shown as `ok`                                 | `fillFromHistory()` rewrote stale log rows to `status: "ok"`                                                      | Check `sidecar.ts` `fillFromHistory`                                                               | Preserve original status + `freshness: "live" \| "cached" \| "stale"`                   | No                                             |
| **P-3 / D8**      | Blank `"Open Kunkun to view"` card at bottom of Menu Bar Overview | `WidgetCardSlot` renders full card for `.redacted` sensitive widgets                                              | Check `WidgetCardSlot.swift` & `MenuBarCoordinator.swift`                                          | Collapse empty/redacted widgets to ≤32pt inline row                                     | No                                             |
| **P-4 / D4**      | Chat `quota-card` only shows Codex plain text                     | `quota-card.tsx` hardcodes `exec:codex-app-server`                                                                | Check `extensions-optional/kuota/src/quota-card.tsx`                                               | Rewrite for 3 providers + Aggregate bar                                                 | No                                             |
| **P-5**           | AI tools lack pace & aggregate fields                             | `get_quota_status` / `get_forecast` stripped pace fields                                                          | Check `sidecar.ts` tool outputs                                                                    | Expose `windowSeconds`, `pace`, `aggregate`, `freshness`                                | No                                             |
| **P-6**           | Plugin dashboard missing Spending / Now / Projects                | `vendors/kuota` submodule lagged & sidecar lacked `/api/agents`                                                   | `git -C ../kunkun-v2.1 submodule status vendors/kuota`                                             | Bump `vendors/kuota` & add `/api/agents` routes                                         | No                                             |
| **P-7**           | Dashboard opens slowly / times out                                | `/api/status` read all 12 providers uncached                                                                      | Check `sidecar.ts` `/api/status`                                                                   | Use `createQuotaService` TTL + singleflight & skip unconfigured                         | No                                             |
| **P-8**           | Raw English exception shown on 500                                | `sendText(500, error.message)`                                                                                    | Check `sidecar.ts` error handler                                                                   | Return fixed error code; keep details in logs                                           | No                                             |
| **P-9**           | Widget only allows Codex                                          | `validateConfiguration` hardcoded `codex`                                                                         | Check `extensions-optional/kuota/src/config.ts`                                                    | Support `"codex" \| "claude" \| "antigravity" \| "all"`                                 | No                                             |
| **P-10**          | Plugin manifest says Codex-only                                   | Legacy description in `package.json`                                                                              | Check `extensions-optional/kuota/package.json`                                                     | Update copy to multi-provider + pace                                                    | No                                             |
| **D3**            | `proxy-fetch.ts` breaks Claude OAuth chunked/gzip JSON            | Hand-rolled HTTP parser lacks chunked/gzip decoding                                                               | Inspect `extensions-optional/kuota/src/proxy-fetch.ts`                                             | Use standard `node:http` / `node:https` or `undici`                                     | No                                             |
| **D7**            | Kunkun Menu Bar looks muddy brown-gray                            | `PanelChrome.swift` omits dark tint scrim over `.popover` vibrancy                                                | Inspect `KunkunDesignKit/PanelChrome.swift`                                                        | Switch to Cold Obsidian tokens (`#0B0D12` / `#13161D`) + scrim                          | No                                             |
| **D6 (Spec §11)** | Monthly plan without `resetAt` (e.g. MiMo) has no pace tick       | API omits reset boundary                                                                                          | Check `kuota aggregate --json`                                                                     | Let user enter `billingDay` (1–31); compute calendar month window                       | **Yes (D6)**                                   |
