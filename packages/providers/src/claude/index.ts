import { spawn } from "node:child_process";
import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { Effect } from "effect";
import {
  makeUnavailableSnapshot,
  normalizeWindow,
  resolveCatalogWindowMeta,
  type QuotaSnapshot,
  type WindowCadence,
  type WindowScope,
} from "@kuota/core";
import { readConfigSync } from "../config.js";

type JsonRecord = Record<string, unknown>;

function record(value: unknown): JsonRecord | null {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as JsonRecord)
    : null;
}

function validPercent(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 && value <= 100;
}

function slug(value: string): string {
  return value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 50);
}

/** Only a Claude subscription OAuth token works; MCP-only and API keys are not quota tokens. */
export function extractClaudeOAuthToken(raw: unknown, now = Date.now()): string | null {
  const oauth = record(record(raw)?.claudeAiOauth);
  const token = oauth?.accessToken;
  const expiresAt = oauth?.expiresAt;
  if (typeof token !== "string" || !token.trim() || !validExpiry(expiresAt, now)) return null;
  return token.trim();
}

function validExpiry(value: unknown, now: number): boolean {
  return typeof value === "number" && Number.isFinite(value) && value > now;
}

const FIVE_HOURS_SEC = 5 * 3600;
const SEVEN_DAYS_SEC = 7 * 24 * 3600;
const FIVE_HOURS_MS = FIVE_HOURS_SEC * 1000;
const SEVEN_DAYS_MS = SEVEN_DAYS_SEC * 1000;
const MAX_CLAUDE_CACHE_AGE_MS = 24 * 3600 * 1000;

/** Claude API reports utilization (used percent), not remaining percent. */
export function parseClaudeOAuthUsage(raw: unknown): QuotaSnapshot {
  const payload = record(raw);
  if (!payload) throw new Error("INVALID_CLAUDE_USAGE");
  const windows: QuotaSnapshot["windows"][number][] = [];
  const add = (
    windowId: string,
    value: unknown,
    meta?: {
      windowSeconds: number;
      cadence: WindowCadence;
      scope: WindowScope;
      scopeLabel?: string;
    },
  ): void => {
    const data = record(value);
    if (!validPercent(data?.utilization)) return;
    const catalog = meta ?? resolveCatalogWindowMeta(windowId);
    const hasReset = data.resets_at !== undefined && data.resets_at !== null;
    const isIdleSession = catalog?.cadence === "session" && !hasReset && data.utilization === 0;
    windows.push(
      normalizeWindow({
        windowId,
        usedPercent: data.utilization,
        resetAt: data.resets_at,
        ...(catalog?.windowSeconds
          ? {
              windowSeconds: catalog.windowSeconds,
              durationSource: "catalog",
              cadence: catalog.cadence,
              scope: catalog.scope,
              ...(catalog.scopeLabel ? { scopeLabel: catalog.scopeLabel } : {}),
            }
          : {}),
        ...(isIdleSession ? { notStarted: true } : {}),
      }),
    );
  };

  add("session.5h", payload.five_hour, {
    windowSeconds: FIVE_HOURS_SEC,
    cadence: "session",
    scope: "all",
  });
  if (validPercent(record(payload.seven_day)?.utilization)) {
    add("weekly.all", payload.seven_day, {
      windowSeconds: SEVEN_DAYS_SEC,
      cadence: "weekly",
      scope: "all",
    });
  } else {
    add("weekly.oauth-apps", payload.seven_day_oauth_apps, {
      windowSeconds: SEVEN_DAYS_SEC,
      cadence: "weekly",
      scope: "model",
      scopeLabel: "OAuth Apps",
    });
  }
  add("weekly.sonnet", payload.seven_day_sonnet, {
    windowSeconds: SEVEN_DAYS_SEC,
    cadence: "weekly",
    scope: "model",
    scopeLabel: "Sonnet",
  });
  add("weekly.opus", payload.seven_day_opus, {
    windowSeconds: SEVEN_DAYS_SEC,
    cadence: "weekly",
    scope: "model",
    scopeLabel: "Opus",
  });
  for (const key of ["fable_weekly", "fable_seven_day", "seven_day_fable"]) {
    if (validPercent(record(payload[key])?.utilization)) {
      add("weekly.fable", payload[key], {
        windowSeconds: SEVEN_DAYS_SEC,
        cadence: "weekly",
        scope: "model",
        scopeLabel: "Fable",
      });
      break;
    }
  }
  for (const key of [
    "seven_day_routines",
    "seven_day_claude_routines",
    "claude_routines",
    "routines",
    "seven_day_cowork",
    "cowork",
  ]) {
    if (validPercent(record(payload[key])?.utilization)) {
      add("weekly.routines", payload[key], {
        windowSeconds: SEVEN_DAYS_SEC,
        cadence: "weekly",
        scope: "model",
        scopeLabel: "Routines",
      });
      break;
    }
  }

  if (Array.isArray(payload.limits)) {
    const seen = new Set<string>();
    for (const entry of payload.limits) {
      const limit = record(entry);
      const model = record(record(limit?.scope)?.model);
      if (limit?.kind !== "weekly_scoped" || !validPercent(limit.percent)) continue;
      const name =
        typeof model?.display_name === "string"
          ? model.display_name
          : typeof model?.id === "string"
            ? model.id
            : "";
      const id = slug(name);
      if (!id || id === "all-models") continue;
      const windowId = `weekly.${id}`;
      if (seen.has(windowId) || windows.some((w) => w.windowId === windowId)) continue;
      seen.add(windowId);
      windows.push(
        normalizeWindow({
          windowId,
          usedPercent: limit.percent,
          resetAt: limit.resets_at,
          windowSeconds: SEVEN_DAYS_SEC,
          durationSource: "catalog",
          cadence: "weekly",
          scope: "model",
          scopeLabel: name || id,
        }),
      );
    }
  }

  return {
    provider: "claude",
    source: "claude-oauth-usage",
    billingModel: "subscription",
    status: windows.length ? "ok" : "unavailable",
    fetchedAt: new Date().toISOString(),
    windows,
    errorCode: windows.length ? null : "NO_MEASURED_QUOTA",
  };
}

export interface ClaudeOptions {
  /** Manually provided existing Claude Code OAuth token; never use Anthropic API keys here. */
  token?: string;
  credentialsFile?: string;
  /** Isolated CLAUDE_CONFIG_DIR for multi-account support (e.g. ~/.kuota/accounts/claude/work). */
  configDir?: string;
  /** Optional `.claude.json` path override for deterministic testing. */
  claudeJsonFile?: string;
  /** Optional plan-usage-history.json path override for deterministic testing. */
  planUsageHistoryFile?: string;
  /** Account identifier & display label for Multi-Account / Pool aggregation. */
  accountId?: string;
  accountLabel?: string;
  /** Allow running `claude` CLI `/usage` PTY fallback when no `.credentials.json` is present. Zero Keychain reads. */
  allowPtyFallback?: boolean;
  /** Override `claude` binary path for CLI fallback. */
  claudeBinary?: string;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
  /** @deprecated Keychain reads are disabled per Owner no-keychain directive; ignored unless file/CLI absent and caller passes function mock. */
  readKeychain?: boolean;
}

const ENDPOINT = "https://api.anthropic.com/api/oauth/usage";
const MAX_BODY = 1024 * 1024;

/** Read at most 1 MiB, without placing raw HTTP error responses in logs or JSON output. */
async function readBoundedResponse(response: Response): Promise<string> {
  if (!response.body) return "";
  const reader = response.body.getReader();
  const buffers: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > MAX_BODY) throw new Error("RESPONSE_TOO_LARGE");
      buffers.push(value);
    }
    const joined = new Uint8Array(total);
    let offset = 0;
    for (const buffer of buffers) {
      joined.set(buffer, offset);
      offset += buffer.byteLength;
    }
    return new TextDecoder().decode(joined);
  } finally {
    reader.releaseLock();
  }
}

async function resolveFileToken(options: ClaudeOptions): Promise<string | null> {
  if (options.token) return options.token.trim() || null;

  // Explicit credentialsFile takes precedence
  if (options.credentialsFile) {
    try {
      return extractClaudeOAuthToken(JSON.parse(await readFile(options.credentialsFile, "utf8")));
    } catch {
      return null;
    }
  }

  // Isolated CLAUDE_CONFIG_DIR reads strictly its own `.credentials.json`
  if (options.configDir) {
    try {
      const isolatedCreds = join(options.configDir, ".credentials.json");
      return extractClaudeOAuthToken(JSON.parse(await readFile(isolatedCreds, "utf8")));
    } catch {
      return null;
    }
  }

  const fromEnvironment = process.env.CLAUDE_CODE_OAUTH_TOKEN;
  if (fromEnvironment?.trim()) return fromEnvironment.trim();

  try {
    const file = join(homedir(), ".claude", ".credentials.json");
    const token = extractClaudeOAuthToken(JSON.parse(await readFile(file, "utf8")));
    if (token) return token;
  } catch {
    // Zero macOS Keychain access: fall through to CLI PTY fallback / Claude Desktop history
  }

  return null;
}

interface HistorySample {
  t: number;
  u: {
    fh?: number;
    sd?: number;
    so?: number;
    sn?: number;
    xu?: number;
  };
}

/**
 * Infers Claude 5h `sessionEnd` and 7d `renewal` timestamps from Claude Desktop's
 * `plan-usage-history.json` transition points (Vorssaint AgentClaudeAppUsage algorithm).
 * Zero Keychain access and zero subprocess overhead.
 */
export function inferClaudePlanHistorySnapshot(
  raw: unknown,
  nowMs = Date.now(),
  requestStartHints: readonly number[] = [],
): QuotaSnapshot | null {
  const obj = record(raw);
  if (!obj || !Array.isArray(obj.samples) || obj.samples.length === 0) return null;

  const samples: HistorySample[] = [];
  for (const item of obj.samples) {
    const s = record(item);
    const t = typeof s?.t === "number" && Number.isFinite(s.t) ? s.t : NaN;
    const u = record(s?.u);
    if (!Number.isFinite(t) || !u) continue;
    const parsedU: HistorySample["u"] = {};
    if (validPercent(u.fh)) parsedU.fh = u.fh;
    if (validPercent(u.sd)) parsedU.sd = u.sd;
    if (validPercent(u.so)) parsedU.so = u.so;
    if (validPercent(u.sn)) parsedU.sn = u.sn;
    if (validPercent(u.xu)) parsedU.xu = u.xu;
    if (
      parsedU.fh !== undefined ||
      parsedU.sd !== undefined ||
      parsedU.so !== undefined ||
      parsedU.sn !== undefined
    ) {
      samples.push({ t, u: parsedU });
    }
  }
  if (samples.length === 0) return null;
  samples.sort((a, b) => a.t - b.t);

  const latest = samples[samples.length - 1]!;
  // Latest reading per metric
  let latestFhSample: HistorySample | null = null;
  let latestSdSample: HistorySample | null = null;
  let latestSonnetSample: HistorySample | null = null;
  for (let i = samples.length - 1; i >= 0; i--) {
    const s = samples[i]!;
    if (!latestFhSample && s.u.fh !== undefined) latestFhSample = s;
    if (!latestSdSample && s.u.sd !== undefined) latestSdSample = s;
    if (!latestSonnetSample && (s.u.sn !== undefined || s.u.so !== undefined))
      latestSonnetSample = s;
    if (latestFhSample && latestSdSample && latestSonnetSample) break;
  }

  // 1. Infer 5h sessionEnd from recent contiguous active fh > 0 bracket
  let inferred5hResetAt: string | null = null;
  let sessionExpiredSinceSample = false;
  if (latestFhSample) {
    if ((latestFhSample.u.fh ?? 0) === 0) {
      sessionExpiredSinceSample = true;
    } else {
      const idx = samples.lastIndexOf(latestFhSample);
      let firstIdx = idx;
      while (firstIdx > 0) {
        const prev = samples[firstIdx - 1]!;
        const curr = samples[firstIdx]!;
        if ((prev.u.fh ?? 0) > 0 && curr.t - prev.t <= FIVE_HOURS_MS) {
          firstIdx -= 1;
        } else {
          break;
        }
      }
      const firstActive = samples[firstIdx]!;
      const prevSample = firstIdx > 0 ? samples[firstIdx - 1]! : null;
      let startMs = firstActive.t;
      if (prevSample && firstActive.t - prevSample.t <= FIVE_HOURS_MS) {
        const narrowed = requestStartHints.find(
          (hint) => Number.isFinite(hint) && hint >= prevSample.t && hint <= firstActive.t,
        );
        startMs = narrowed ?? Math.round((prevSample.t + firstActive.t) / 2);
      }
      const sessionEndMs = startMs + FIVE_HOURS_MS;
      if (sessionEndMs > nowMs) {
        inferred5hResetAt = new Date(sessionEndMs).toISOString();
      } else {
        sessionExpiredSinceSample = true;
      }
    }
  }

  // 2. Infer 7d renewal by scanning backward for > 1 percentage point drop in u.sd
  let inferred7dResetAt: string | null = null;
  let weeklyExpiredSinceSample = false;
  const sdSamples = samples.filter(
    (s): s is HistorySample & { u: { sd: number } } => s.u.sd !== undefined,
  );
  const weeklyAnchorTime = latestSdSample?.t ?? latestSonnetSample?.t ?? latest.t;
  for (let i = sdSamples.length - 1; i > 0; i--) {
    const curr = sdSamples[i]!;
    const prev = sdSamples[i - 1]!;
    if (prev.u.sd - curr.u.sd > 1) {
      // Anchor renewal to transition midpoint, aligned to old sample hour-of-day as Vorssaint does
      const transition = new Date(Math.round((prev.t + curr.t) / 2));
      const oldDate = new Date(prev.t);
      transition.setUTCHours(oldDate.getUTCHours(), 0, 0, 0);
      let candidateMs = transition.getTime();
      if (candidateMs < prev.t) candidateMs += SEVEN_DAYS_MS;
      while (candidateMs <= weeklyAnchorTime) {
        candidateMs += SEVEN_DAYS_MS;
      }
      if (candidateMs > nowMs && candidateMs - weeklyAnchorTime <= SEVEN_DAYS_MS * 2) {
        inferred7dResetAt = new Date(candidateMs).toISOString();
      } else if (candidateMs <= nowMs) {
        weeklyExpiredSinceSample = true;
      }
      break;
    }
  }

  const windows: QuotaSnapshot["windows"][number][] = [];
  const fhFresh = latestFhSample?.u.fh !== undefined && nowMs - latestFhSample.t <= FIVE_HOURS_MS;
  if (fhFresh && latestFhSample) {
    const idle = sessionExpiredSinceSample || latestFhSample.u.fh === 0;
    windows.push(
      normalizeWindow({
        windowId: "session.5h",
        usedPercent: idle ? 0 : latestFhSample.u.fh!,
        resetAt: idle ? null : inferred5hResetAt,
        ...(inferred5hResetAt && !idle ? { resetInferred: true } : {}),
        ...(idle ? { notStarted: true } : {}),
        windowSeconds: FIVE_HOURS_SEC,
        durationSource: "catalog",
        cadence: "session",
        scope: "all",
      }),
    );
  }

  const sdFresh =
    latestSdSample?.u.sd !== undefined &&
    !weeklyExpiredSinceSample &&
    nowMs - latestSdSample.t <= SEVEN_DAYS_MS;
  if (sdFresh && latestSdSample) {
    windows.push(
      normalizeWindow({
        windowId: "weekly.all",
        usedPercent: latestSdSample.u.sd!,
        resetAt: inferred7dResetAt,
        ...(inferred7dResetAt ? { resetInferred: true } : {}),
        windowSeconds: SEVEN_DAYS_SEC,
        durationSource: "catalog",
        cadence: "weekly",
        scope: "all",
      }),
    );
  }

  const narrowPercent = latestSonnetSample?.u.sn ?? latestSonnetSample?.u.so;
  const sonnetFresh =
    narrowPercent !== undefined &&
    latestSonnetSample !== null &&
    !weeklyExpiredSinceSample &&
    nowMs - latestSonnetSample.t <= SEVEN_DAYS_MS;
  if (sonnetFresh && narrowPercent !== undefined) {
    windows.push(
      normalizeWindow({
        windowId: "weekly.sonnet",
        usedPercent: narrowPercent,
        resetAt: inferred7dResetAt,
        ...(inferred7dResetAt ? { resetInferred: true } : {}),
        windowSeconds: SEVEN_DAYS_SEC,
        durationSource: "catalog",
        cadence: "weekly",
        scope: "model",
        scopeLabel: "Sonnet",
      }),
    );
  }

  if (windows.length === 0) return null;
  const authoritativeSample =
    (sdFresh ? latestSdSample : null) ??
    (fhFresh ? latestFhSample : null) ??
    (sonnetFresh ? latestSonnetSample : null) ??
    latest;
  return {
    provider: "claude",
    status: "ok",
    fetchedAt: new Date(authoritativeSample.t).toISOString(),
    source: "claude-desktop-history",
    billingModel: "subscription",
    windows,
    errorCode: null,
  };
}

const ANSI_CSI_RE = new RegExp(`${String.fromCharCode(0x1b)}\\[[0-9;?]*[ -/]*[@-~]`, "g");
const ANSI_OSC_RE = new RegExp(
  `${String.fromCharCode(0x1b)}\\][^${String.fromCharCode(0x07)}]*(?:${String.fromCharCode(0x07)}|${String.fromCharCode(0x1b)}\\\\)`,
  "g",
);

/** Strips ANSI CSI/OSC sequences from PTY output. */
function stripAnsi(text: string): string {
  return text.replace(ANSI_CSI_RE, " ").replace(ANSI_OSC_RE, " ");
}

function parsePercentLine(chunk: string): number | null {
  const usedMatch = /(\d+(?:\.\d+)?)\s*%\s*used/i.exec(chunk);
  if (usedMatch) return Number(usedMatch[1]);
  const leftMatch = /(\d+(?:\.\d+)?)\s*%\s*(?:left|remaining)/i.exec(chunk);
  if (leftMatch) return Number((100 - Number(leftMatch[1])).toFixed(2));
  return null;
}

/**
 * Parses `claude` CLI `/usage` PTY screen text (session, weekly all/sonnet/opus/fable)
 * cleanly without reading OS Keychain.
 */
export function parseClaudeCliUsageText(rawText: string, now = new Date()): QuotaSnapshot | null {
  const clean = stripAnsi(rawText);
  const windows: QuotaSnapshot["windows"][number][] = [];

  const extractSection = (
    headingRe: RegExp,
    windowId: string,
    meta: {
      windowSeconds: number;
      cadence: WindowCadence;
      scope: WindowScope;
      scopeLabel?: string;
    },
  ): void => {
    const match = headingRe.exec(clean);
    if (!match) return;
    const snippet = clean.slice(match.index, match.index + 240);
    const usedPercent = parsePercentLine(snippet);
    if (usedPercent === null) return;
    windows.push(
      normalizeWindow({
        windowId,
        usedPercent,
        resetAt: null,
        windowSeconds: meta.windowSeconds,
        durationSource: "catalog",
        cadence: meta.cadence,
        scope: meta.scope,
        ...(meta.scopeLabel ? { scopeLabel: meta.scopeLabel } : {}),
        ...(meta.cadence === "session" && usedPercent === 0 ? { notStarted: true } : {}),
      }),
    );
  };

  extractSection(/current\s+session/i, "session.5h", {
    windowSeconds: FIVE_HOURS_SEC,
    cadence: "session",
    scope: "all",
  });
  extractSection(/current\s+week\s*\(\s*all\s+models\s*\)/i, "weekly.all", {
    windowSeconds: SEVEN_DAYS_SEC,
    cadence: "weekly",
    scope: "all",
  });
  extractSection(/current\s+week\s*\(\s*sonnet[^)]*\)/i, "weekly.sonnet", {
    windowSeconds: SEVEN_DAYS_SEC,
    cadence: "weekly",
    scope: "model",
    scopeLabel: "Sonnet",
  });
  extractSection(/current\s+week\s*\(\s*opus[^)]*\)/i, "weekly.opus", {
    windowSeconds: SEVEN_DAYS_SEC,
    cadence: "weekly",
    scope: "model",
    scopeLabel: "Opus",
  });
  extractSection(/current\s+week\s*\(\s*fable[^)]*\)/i, "weekly.fable", {
    windowSeconds: SEVEN_DAYS_SEC,
    cadence: "weekly",
    scope: "model",
    scopeLabel: "Fable",
  });

  if (windows.length === 0) return null;
  return {
    provider: "claude",
    status: "ok",
    fetchedAt: now.toISOString(),
    source: "claude-cli-pty",
    billingModel: "subscription",
    windows,
    errorCode: null,
  };
}

function probeClaudeCliUsage(options: ClaudeOptions): Promise<QuotaSnapshot | null> {
  return new Promise((resolve) => {
    const binary = options.claudeBinary ?? "claude";
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      ...(options.configDir ? { CLAUDE_CONFIG_DIR: options.configDir } : {}),
    };
    const isMac = process.platform === "darwin";
    const cmd = isMac ? "/usr/bin/script" : binary;
    const args = isMac
      ? ["-q", "/dev/null", binary, "/usage", "--dangerously-skip-permissions"]
      : ["/usage"];
    let stdout = "";
    let settled = false;
    const child = spawn(cmd, args, { env, stdio: ["pipe", "pipe", "ignore"] });
    const done = (snap: QuotaSnapshot | null) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (!child.killed && child.exitCode === null) child.kill("SIGTERM");
      resolve(snap);
    };
    const timer = setTimeout(
      () => done(parseClaudeCliUsageText(stdout)),
      options.timeoutMs ?? 6000,
    );
    child.stdout?.on("data", (chunk: Buffer) => {
      if (stdout.length < 65_536) stdout += chunk.toString("utf8");
      const parsed = parseClaudeCliUsageText(stdout);
      if (parsed && parsed.windows.length >= 2) done(parsed);
    });
    child.once("error", () => done(null));
    child.once("close", () => done(parseClaudeCliUsageText(stdout)));
    setTimeout(() => {
      try {
        child.stdin?.write("\r");
      } catch {}
    }, 800);
  });
}

function normalizeClaudeTierString(raw: string): string | null {
  const lower = raw.trim().toLowerCase();
  if (!lower) return null;
  if (/(?:^|[\s_-])max[\s_-]?20x(?:$|[\s_-])|\b20x\b/.test(lower)) return "Max 20x";
  if (/(?:^|[\s_-])max[\s_-]?5x(?:$|[\s_-])|\b5x\b/.test(lower)) return "Max 5x";
  if (/(?:^|[\s_-])pro(?:$|[\s_-])/.test(lower)) return "Pro";
  if (/(?:^|[\s_-])team(?:$|[\s_-])/.test(lower)) return "Team";
  if (/(?:^|[\s_-])enterprise(?:$|[\s_-])/.test(lower)) return "Enterprise";
  return null;
}

/** Extracts a normalized plan display string from Claude Code `oauthAccount` metadata. */
export function extractClaudePlanType(oauthAccountRaw: unknown): string | null {
  const account = record(oauthAccountRaw);
  if (!account) return null;
  for (const field of [account.userRateLimitTier, account.organizationRateLimitTier]) {
    if (typeof field === "string") {
      const normalized = normalizeClaudeTierString(field);
      if (normalized) return normalized;
    }
  }
  if (typeof account.planDisplayName === "string" && account.planDisplayName.trim()) {
    const trimmed = account.planDisplayName.trim();
    return normalizeClaudeTierString(trimmed) ?? trimmed;
  }
  for (const field of [account.organizationRateLimitTier, account.organizationType]) {
    if (typeof field === "string" && field.trim()) {
      const normalized = normalizeClaudeTierString(field);
      if (normalized) return normalized;
      if (/max/i.test(field)) return "Max";
    }
  }
  return null;
}

function normalizeCachedUtilization(utilization: JsonRecord): JsonRecord {
  const out: JsonRecord = { ...utilization };
  for (const key of [
    "five_hour",
    "seven_day",
    "seven_day_oauth_apps",
    "seven_day_sonnet",
    "seven_day_opus",
    "fable_weekly",
    "fable_seven_day",
    "seven_day_fable",
  ]) {
    if (validPercent(out[key])) {
      out[key] = { utilization: out[key] };
    }
  }

  const limitsArr: JsonRecord[] = [];
  if (Array.isArray(out.limits)) {
    for (const item of out.limits) {
      const entry = record(item);
      if (!entry) continue;
      if (entry.kind === "weekly_all" && !validPercent(record(out.seven_day)?.utilization)) {
        const pct = validPercent(entry.percent) ? entry.percent : entry.utilization;
        if (validPercent(pct)) {
          out.seven_day = { utilization: pct, resets_at: entry.resets_at ?? null };
        }
      }
      limitsArr.push(entry);
    }
  } else {
    const limitsObj = record(out.limits);
    if (limitsObj) {
      const weeklyAll = record(limitsObj.weekly_all);
      if (weeklyAll && !validPercent(record(out.seven_day)?.utilization)) {
        const pct = validPercent(weeklyAll.utilization)
          ? weeklyAll.utilization
          : weeklyAll.percent;
        if (validPercent(pct)) {
          out.seven_day = { utilization: pct, resets_at: weeklyAll.resets_at ?? null };
        }
      }
      const weeklyScoped = record(limitsObj.weekly_scoped);
      if (weeklyScoped) {
        const pct = validPercent(weeklyScoped.utilization)
          ? weeklyScoped.utilization
          : weeklyScoped.percent;
        if (validPercent(pct)) {
          const existingModel = record(record(weeklyScoped.scope)?.model);
          const label =
            typeof weeklyScoped.label === "string" && weeklyScoped.label.trim()
              ? weeklyScoped.label.trim()
              : typeof existingModel?.display_name === "string" && existingModel.display_name.trim()
                ? existingModel.display_name.trim()
                : "Sonnet";
          limitsArr.push({
            kind: "weekly_scoped",
            percent: pct,
            resets_at: weeklyScoped.resets_at ?? null,
            scope: { model: { display_name: label } },
          });
        }
      }
      out.limits = limitsArr;
    }
  }

  return out;
}

/**
 * Parses `~/.claude.json`'s `cachedUsageUtilization` and `oauthAccount` into a
 * `QuotaSnapshot` (returns `null` when missing, older than 24h, or all windows rolled over).
 */
export function parseClaudeCodeCacheSnapshot(
  raw: unknown,
  nowMs = Date.now(),
): QuotaSnapshot | null {
  const root = record(raw);
  if (!root) return null;
  const planType = extractClaudePlanType(root.oauthAccount);
  const cache =
    record(root.cachedUsageUtilization) ??
    (root.utilization && root.fetchedAtMs !== undefined ? root : null);
  if (!cache) return null;

  const fetchedAtMs =
    typeof cache.fetchedAtMs === "number" && Number.isFinite(cache.fetchedAtMs)
      ? cache.fetchedAtMs
      : NaN;
  if (!Number.isFinite(fetchedAtMs) || nowMs - fetchedAtMs > MAX_CLAUDE_CACHE_AGE_MS) {
    return null;
  }

  const utilization = record(cache.utilization);
  if (!utilization) return null;

  let parsed: QuotaSnapshot;
  try {
    parsed = parseClaudeOAuthUsage(normalizeCachedUtilization(utilization));
  } catch {
    return null;
  }

  const windows = parsed.windows.filter((w) => {
    if (w.resetAt !== null) {
      const resetMs = Date.parse(w.resetAt);
      if (Number.isFinite(resetMs) && resetMs <= nowMs) return false;
    } else if (w.windowId === "session.5h" && w.usedPercent !== null && w.usedPercent > 0) {
      if (nowMs - fetchedAtMs > FIVE_HOURS_MS) return false;
    }
    return true;
  });

  if (windows.length === 0) return null;
  return {
    provider: "claude",
    status: "ok",
    fetchedAt: new Date(fetchedAtMs).toISOString(),
    source: "claude-code-cache",
    billingModel: "subscription",
    ...(planType ? { planType } : {}),
    windows,
    errorCode: null,
  };
}

function resolveClaudeJsonPath(options: ClaudeOptions): string | null {
  if (options.claudeJsonFile) return options.claudeJsonFile;
  if (options.credentialsFile || options.token || options.planUsageHistoryFile) return null;
  const defaultClaudeDir = resolve(join(homedir(), ".claude"));
  if (options.configDir) {
    if (resolve(options.configDir) === defaultClaudeDir) {
      return join(homedir(), ".claude.json");
    }
    return join(options.configDir, ".claude.json");
  }
  const envConfigDir = process.env.CLAUDE_CONFIG_DIR?.trim();
  if (envConfigDir) {
    if (resolve(envConfigDir) === defaultClaudeDir) {
      return join(homedir(), ".claude.json");
    }
    return join(envConfigDir, ".claude.json");
  }
  return join(homedir(), ".claude.json");
}

async function tryReadClaudeCodeCache(
  options: ClaudeOptions,
  nowMs = Date.now(),
): Promise<{ snapshot: QuotaSnapshot | null; planType: string | null }> {
  const path = resolveClaudeJsonPath(options);
  if (!path) return { snapshot: null, planType: null };
  try {
    const raw = JSON.parse(await readFile(path, "utf8"));
    const planType = extractClaudePlanType(record(raw)?.oauthAccount);
    const snapshot = parseClaudeCodeCacheSnapshot(raw, nowMs);
    return { snapshot, planType };
  } catch {
    return { snapshot: null, planType: null };
  }
}

async function tryReadLocalPlanUsage(options: ClaudeOptions): Promise<QuotaSnapshot | null> {
  if (!options.planUsageHistoryFile && process.platform !== "darwin") return null;
  const path =
    options.planUsageHistoryFile ??
    join(homedir(), "Library", "Application Support", "Claude", "plan-usage-history.json");
  try {
    const raw = JSON.parse(await readFile(path, "utf8"));
    return inferClaudePlanHistorySnapshot(raw);
  } catch {
    return null;
  }
}

/**
 * Zero-Keychain Claude quota reader:
 * 1) Explicit token / `<configDir>/.credentials.json` -> `/api/oauth/usage` (with Fable)
 * 2) `~/.claude.json` `cachedUsageUtilization` (compared for freshness vs `plan-usage-history.json`)
 * 3) Optional `claude` CLI `/usage` PTY fallback when enabled
 * 4) Default account fallback: Vorssaint `plan-usage-history.json` inference
 */
export function readClaude(options: ClaudeOptions = {}): Effect.Effect<QuotaSnapshot> {
  return Effect.promise(async () => {
    const withAccount = (snap: QuotaSnapshot, fallbackPlanType?: string | null): QuotaSnapshot => ({
      ...snap,
      ...(!snap.planType && fallbackPlanType ? { planType: fallbackPlanType } : {}),
      ...(options.accountId ? { accountId: options.accountId } : {}),
      ...(options.accountLabel ? { accountLabel: options.accountLabel } : {}),
    });

    const cacheResult = await tryReadClaudeCodeCache(options);
    const token = await resolveFileToken(options);
    if (!token) {
      const historyEligible =
        (!options.configDir &&
          !options.credentialsFile &&
          !options.token &&
          !options.claudeJsonFile) ||
        Boolean(options.planUsageHistoryFile);
      const historySnap = historyEligible ? await tryReadLocalPlanUsage(options) : null;

      if (cacheResult.snapshot) {
        if (
          historySnap &&
          Date.parse(historySnap.fetchedAt) > Date.parse(cacheResult.snapshot.fetchedAt)
        ) {
          return withAccount(historySnap, cacheResult.planType);
        }
        return withAccount(cacheResult.snapshot, cacheResult.planType);
      }

      const cliFallbackEnabled =
        options.allowPtyFallback ?? readConfigSync().claudeCliFallbackEnabled === true;
      if (cliFallbackEnabled && !options.credentialsFile) {
        const cliSnap = await probeClaudeCliUsage(options);
        if (cliSnap) return withAccount(cliSnap, cacheResult.planType);
      }

      if (historySnap) return withAccount(historySnap, cacheResult.planType);
      return withAccount(makeUnavailableSnapshot("claude", "AUTH_REQUIRED", "unauthenticated"));
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), options.timeoutMs ?? 12000);
    try {
      const request = (url: string, agent: string): Promise<Response> =>
        (options.fetchImpl ?? fetch)(url, {
          method: "GET",
          redirect: "error",
          cache: "no-store",
          headers: {
            Authorization: `Bearer ${token}`,
            Accept: "application/json",
            "Content-Type": "application/json",
            "anthropic-beta": "oauth-2025-04-20",
            "User-Agent": agent,
          },
          signal: controller.signal,
        });

      // Anthropic's private usage endpoint may reject the optional reset inventory query.
      let response = await request(`${ENDPOINT}?cedar_ember=1`, "claude-cli/2.1.0 (external, cli)");
      if (response.status === 400 || response.status === 403) {
        response = await request(ENDPOINT, "claude-code/2.1.0");
      }
      if (response.status === 401)
        return withAccount(makeUnavailableSnapshot("claude", "AUTH_REQUIRED", "unauthenticated"));
      if (response.status === 429)
        return withAccount(makeUnavailableSnapshot("claude", "RATE_LIMITED"));
      if (response.status !== 200)
        return withAccount(makeUnavailableSnapshot("claude", "HTTP_ERROR"));
      const content = await readBoundedResponse(response);
      try {
        return withAccount(parseClaudeOAuthUsage(JSON.parse(content)), cacheResult.planType);
      } catch {
        return withAccount(makeUnavailableSnapshot("claude", "PROTOCOL_ERROR"));
      }
    } catch (error) {
      return withAccount(
        makeUnavailableSnapshot(
          "claude",
          controller.signal.aborted
            ? "TIMEOUT"
            : error instanceof Error && error.message === "RESPONSE_TOO_LARGE"
              ? "OUTPUT_TOO_LARGE"
              : "NETWORK_ERROR",
        ),
      );
    } finally {
      clearTimeout(timer);
    }
  });
}
