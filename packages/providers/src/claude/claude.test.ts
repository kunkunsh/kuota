import { describe, expect, it } from "vitest";
import { Effect } from "effect";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  extractClaudeOAuthToken,
  extractClaudePlanType,
  inferClaudePlanHistorySnapshot,
  parseClaudeCliUsageText,
  parseClaudeCodeCacheSnapshot,
  parseClaudeOAuthUsage,
  readClaude,
} from "./index.js";

describe("Claude OAuth usage parser", () => {
  it("reads session, weekly and scoped model quota with windowSeconds and scope", () => {
    const usage = parseClaudeOAuthUsage({
      five_hour: { utilization: 12, resets_at: "2026-11-06T12:00:00Z" },
      seven_day: { utilization: 38 },
      seven_day_sonnet: { utilization: 50 },
      seven_day_opus: { utilization: 63 },
      limits: [
        { kind: "weekly_scoped", percent: 25, scope: { model: { display_name: "Fable" } } },
        { kind: "daily_scoped", percent: 10, scope: { model: { display_name: "Other" } } },
      ],
    });
    expect(
      usage.windows.map(({ windowId, remainingPercent, windowSeconds, durationSource, scope }) => [
        windowId,
        remainingPercent,
        windowSeconds,
        durationSource,
        scope,
      ]),
    ).toEqual([
      ["session.5h", 88, 18000, "catalog", "all"],
      ["weekly.all", 62, 604800, "catalog", "all"],
      ["weekly.sonnet", 50, 604800, "catalog", "model"],
      ["weekly.opus", 37, 604800, "catalog", "model"],
      ["weekly.fable", 75, 604800, "catalog", "model"],
    ]);
    expect(usage.windows[0]?.resetAt).toBe("2026-11-06T12:00:00.000Z");
  });

  it("marks idle 0% session window without resets_at as notStarted (E4)", () => {
    const usage = parseClaudeOAuthUsage({
      five_hour: { utilization: 0, resets_at: null },
      seven_day: { utilization: 44, resets_at: "2026-11-30T15:00:00Z" },
    });
    expect(usage.windows[0]?.notStarted).toBe(true);
    expect(usage.windows[0]?.windowSeconds).toBe(18000);
    expect(usage.windows[1]?.notStarted).toBeUndefined();
  });

  it("rejects boolean, null or malformed percentages instead of showing 100% remaining", () => {
    const usage = parseClaudeOAuthUsage({
      five_hour: { utilization: null },
      seven_day: { utilization: true },
    });
    expect(usage.windows).toEqual([]);
    expect(usage.status).toBe("unavailable");
    const fallback = parseClaudeOAuthUsage({ seven_day_oauth_apps: { utilization: 71 } });
    expect(fallback.windows[0]?.windowId).toBe("weekly.oauth-apps");
  });

  it("extracts only a valid Claude OAuth access token, not MCP-only keychain state", () => {
    expect(extractClaudeOAuthToken({ mcpOAuth: { accessToken: "mcp" } })).toBeNull();
    expect(
      extractClaudeOAuthToken({
        claudeAiOauth: { accessToken: "test-token", expiresAt: Date.now() + 60000 },
      }),
    ).toBe("test-token");
    expect(
      extractClaudeOAuthToken({
        claudeAiOauth: { accessToken: "expired", expiresAt: Date.now() - 1 },
      }),
    ).toBeNull();
  });
});

describe("Claude OAuth HTTP transport", () => {
  it("uses existing credentials with a bounded read, never returns a token", async () => {
    const dir = await mkdtemp(join(tmpdir(), "kuota-claude-"));
    const credentialsFile = join(dir, "credentials.json");
    try {
      await writeFile(
        credentialsFile,
        JSON.stringify({
          claudeAiOauth: {
            accessToken: "sensitive-test-token",
            expiresAt: Date.now() + 60000,
          },
        }),
        { mode: 0o600 },
      );
      const requests: Array<{ url: string; header: string | null }> = [];
      const fetchImpl: typeof fetch = async (url, init) => {
        const headers = new Headers(init?.headers);
        requests.push({ url: String(url), header: headers.get("Authorization") });
        return new Response(JSON.stringify({ five_hour: { utilization: 21 } }), { status: 200 });
      };
      const result = await Effect.runPromise(readClaude({ credentialsFile, fetchImpl }));
      expect(result.windows[0]?.remainingPercent).toBe(79);
      expect(requests[0]?.url).toBe("https://api.anthropic.com/api/oauth/usage?cedar_ember=1");
      expect(requests[0]?.header).toBe("Bearer sensitive-test-token");
      expect(JSON.stringify(result)).not.toContain("sensitive-test-token");
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("prefers explicit credentialsFile over CLAUDE_CODE_OAUTH_TOKEN env", async () => {
    const dir = await mkdtemp(join(tmpdir(), "kuota-claude-prec-"));
    const credentialsFile = join(dir, "credentials.json");
    const prevEnv = process.env.CLAUDE_CODE_OAUTH_TOKEN;
    process.env.CLAUDE_CODE_OAUTH_TOKEN = "env-token";
    try {
      await writeFile(
        credentialsFile,
        JSON.stringify({
          claudeAiOauth: {
            accessToken: "file-token",
            expiresAt: Date.now() + 60000,
          },
        }),
        { mode: 0o600 },
      );
      let seenAuth: string | null = null;
      const fetchImpl: typeof fetch = async (_url, init) => {
        seenAuth = new Headers(init?.headers).get("Authorization");
        return new Response(JSON.stringify({ five_hour: { utilization: 10 } }), { status: 200 });
      };
      await Effect.runPromise(readClaude({ credentialsFile, fetchImpl }));
      expect(seenAuth).toBe("Bearer file-token");
    } finally {
      if (prevEnv === undefined) delete process.env.CLAUDE_CODE_OAUTH_TOKEN;
      else process.env.CLAUDE_CODE_OAUTH_TOKEN = prevEnv;
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("classifies missing credentials and unauthorized responses without automatic Keychain prompt", async () => {
    const noCreds = await Effect.runPromise(
      readClaude({ credentialsFile: "/no/such/kuota-claude-credentials", readKeychain: false }),
    );
    expect(noCreds.status).toBe("unauthenticated");
    expect(noCreds.errorCode).toBe("AUTH_REQUIRED");
    const denied = await Effect.runPromise(
      readClaude({ token: "test", fetchImpl: async () => new Response("{}", { status: 401 }) }),
    );
    expect(denied.status).toBe("unauthenticated");
    expect(denied.errorCode).toBe("AUTH_REQUIRED");
  });

  it("parses top-level Fable keys in Claude OAuth usage", () => {
    const usage = parseClaudeOAuthUsage({
      five_hour: { utilization: 10, resets_at: "2026-11-27T05:00:00Z" },
      seven_day: { utilization: 25, resets_at: "2026-12-01T00:00:00Z" },
      fable_weekly: { utilization: 40, resets_at: "2026-12-01T00:00:00Z" },
    });
    const fable = usage.windows.find((w) => w.windowId === "weekly.fable");
    expect(fable?.remainingPercent).toBe(60);
    expect(fable?.windowSeconds).toBe(604_800);
    expect(fable?.scopeLabel).toBe("Fable");
  });

  it("infers 5h sessionEnd and 7d renewal from Vorssaint plan-usage-history transitions", () => {
    const nowMs = Date.parse("2026-11-27T04:00:00.000Z");
    const raw = {
      version: 2,
      samples: [
        // Older 7d cycle at 68% -> reset drop to 2% between 11-22T18:00Z and 11-22T19:00Z
        { t: Date.parse("2026-11-22T18:00:00.000Z"), u: { fh: 0, sd: 68 } },
        { t: Date.parse("2026-11-22T19:00:00.000Z"), u: { fh: 0, sd: 2 } },
        // Current 5h session starts between 01:00Z (0%) and 01:30Z (14%)
        { t: Date.parse("2026-11-27T01:00:00.000Z"), u: { fh: 0, sd: 35 } },
        { t: Date.parse("2026-11-27T01:30:00.000Z"), u: { fh: 14, sd: 38, sn: 22 } },
        { t: Date.parse("2026-11-27T03:00:00.000Z"), u: { fh: 42, sd: 41, sn: 22 } },
      ],
    };
    const snap = inferClaudePlanHistorySnapshot(raw, nowMs);
    expect(snap?.source).toBe("claude-desktop-history");
    const sess = snap?.windows.find((w) => w.windowId === "session.5h");
    const weekly = snap?.windows.find((w) => w.windowId === "weekly.all");
    const sonnet = snap?.windows.find((w) => w.windowId === "weekly.sonnet");
    expect(sess?.remainingPercent).toBe(58);
    expect(sess?.resetInferred).toBe(true);
    // Bracketing midpoint = 01:15Z + 5h = 06:15Z
    expect(sess?.resetAt).toBe("2026-11-27T06:15:00.000Z");
    expect(weekly?.remainingPercent).toBe(59);
    expect(weekly?.resetInferred).toBe(true);
    // 7 days after Nov 22 18:00 UTC -> Nov 29 18:00 UTC
    expect(weekly?.resetAt).toBe("2026-11-29T18:00:00.000Z");
    expect(sonnet?.remainingPercent).toBe(78);
  });

  it("parses ANSI-colored Claude CLI /usage output including Fable", () => {
    const ansi = [
      "\u001b[1mSettings: Status  Config  Usage\u001b[0m",
      "Current session          35% used",
      "Current week (all models) 48% used",
      "Current week (Sonnet only) 20% used",
      "Current week (Fable)     15% used",
    ].join("\n");
    const snap = parseClaudeCliUsageText(ansi, new Date("2026-11-27T00:00:00Z"));
    expect(snap?.source).toBe("claude-cli-pty");
    expect(snap?.windows.map((w) => [w.windowId, w.usedPercent, w.windowSeconds])).toEqual([
      ["session.5h", 35, 18000],
      ["weekly.all", 48, 604800],
      ["weekly.sonnet", 20, 604800],
      ["weekly.fable", 15, 604800],
    ]);
  });

  it("isolates multiple accounts via CLAUDE_CONFIG_DIR without touching default credentials", async () => {
    const dir = await mkdtemp(join(tmpdir(), "kuota-claude-dir-"));
    try {
      await writeFile(
        join(dir, ".credentials.json"),
        JSON.stringify({
          claudeAiOauth: {
            accessToken: "work-account-token",
            expiresAt: Date.now() + 60_000,
          },
        }),
        { mode: 0o600 },
      );
      let seenAuth: string | null = null;
      const snap = await Effect.runPromise(
        readClaude({
          configDir: dir,
          accountId: "work",
          accountLabel: "Work Max",
          fetchImpl: async (_url, init) => {
            seenAuth = new Headers(init?.headers).get("Authorization");
            return new Response(JSON.stringify({ five_hour: { utilization: 30 } }), {
              status: 200,
            });
          },
        }),
      );
      expect(seenAuth).toBe("Bearer work-account-token");
      expect(snap.accountId).toBe("work");
      expect(snap.accountLabel).toBe("Work Max");
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});

describe("Claude Code ~/.claude.json cache & weekly staleness", () => {
  it("extracts normalized planType from oauthAccount tiers and display names", () => {
    expect(
      extractClaudePlanType({
        organizationRateLimitTier: "default_claude_max_20x",
        planDisplayName: "Ultra",
      }),
    ).toBe("Max 20x");
    expect(extractClaudePlanType({ organizationRateLimitTier: "default_claude_max_5x" })).toBe(
      "Max 5x",
    );
    expect(extractClaudePlanType({ organizationRateLimitTier: "claude_pro" })).toBe("Pro");
    expect(extractClaudePlanType({ planDisplayName: "Ultra" })).toBe("Ultra");
    expect(extractClaudePlanType({})).toBeNull();
  });

  it("parses ~/.claude.json cachedUsageUtilization with seven_day, five_hour: null, limits, and planType", () => {
    const nowMs = Date.parse("2026-12-01T19:20:00.000Z");
    const snap = parseClaudeCodeCacheSnapshot(
      {
        oauthAccount: {
          planDisplayName: "Ultra",
          organizationRateLimitTier: "default_claude_max_20x",
        },
        cachedUsageUtilization: {
          fetchedAtMs: Date.parse("2026-12-01T19:14:53.971Z"),
          utilization: {
            five_hour: null,
            seven_day: {
              utilization: 27,
              resets_at: "2026-12-07T12:59:59.721736+00:00",
            },
            limits: [
              {
                kind: "weekly_all",
                percent: 27,
                resets_at: "2026-12-07T12:59:59.721736+00:00",
              },
              {
                kind: "weekly_scoped",
                percent: 45,
                resets_at: "2026-12-07T12:59:59.721996+00:00",
                scope: { model: { display_name: "Fable" } },
              },
            ],
          },
        },
      },
      nowMs,
    );
    expect(snap?.source).toBe("claude-code-cache");
    expect(snap?.status).toBe("ok");
    expect(snap?.planType).toBe("Max 20x");
    expect(snap?.fetchedAt).toBe("2026-12-01T19:14:53.971Z");
    expect(snap?.windows.map((w) => [w.windowId, w.usedPercent, w.remainingPercent])).toEqual([
      ["weekly.all", 27, 73],
      ["weekly.fable", 45, 55],
    ]);
  });

  it("supports numeric seven_day shorthand and object-shaped limits in cache", () => {
    const nowMs = Date.parse("2026-12-01T19:20:00.000Z");
    const snap = parseClaudeCodeCacheSnapshot(
      {
        oauthAccount: { organizationRateLimitTier: "claude_pro" },
        cachedUsageUtilization: {
          fetchedAtMs: nowMs - 60_000,
          utilization: {
            five_hour: null,
            seven_day: 27,
            limits: {
              weekly_scoped: {
                utilization: 15,
                resets_at: "2026-12-07T12:00:00.000Z",
                label: "Sonnet",
              },
            },
          },
        },
      },
      nowMs,
    );
    expect(snap?.planType).toBe("Pro");
    expect(snap?.windows.map((w) => [w.windowId, w.usedPercent])).toEqual([
      ["weekly.all", 27],
      ["weekly.sonnet", 15],
    ]);
  });

  it("drops rolled-over windows and rejects >24h stale ~/.claude.json caches", () => {
    const nowMs = Date.parse("2026-12-01T19:20:00.000Z");
    const partialRollover = parseClaudeCodeCacheSnapshot(
      {
        cachedUsageUtilization: {
          fetchedAtMs: nowMs - 3 * 3600_000,
          utilization: {
            five_hour: { utilization: 62, resets_at: "2026-12-01T18:00:00.000Z" },
            seven_day: { utilization: 27, resets_at: "2026-12-07T12:00:00.000Z" },
          },
        },
      },
      nowMs,
    );
    expect(partialRollover?.windows.map((w) => w.windowId)).toEqual(["weekly.all"]);

    const staleCache = parseClaudeCodeCacheSnapshot(
      {
        cachedUsageUtilization: {
          fetchedAtMs: nowMs - 25 * 3600_000,
          utilization: {
            seven_day: { utilization: 27, resets_at: "2026-12-07T12:00:00.000Z" },
          },
        },
      },
      nowMs,
    );
    expect(staleCache).toBeNull();
  });

  it("picks the fresher source between ~/.claude.json cache and plan-usage-history.json", async () => {
    const dir = await mkdtemp(join(tmpdir(), "kuota-claude-fresh-"));
    const claudeJsonFile = join(dir, ".claude.json");
    const planUsageHistoryFile = join(dir, "plan-usage-history.json");
    const nowMs = Date.now();
    try {
      // 1. Fresh cache (10m ago) beats older desktop history (1d ago)
      await writeFile(
        claudeJsonFile,
        JSON.stringify({
          oauthAccount: { organizationRateLimitTier: "default_claude_max_20x" },
          cachedUsageUtilization: {
            fetchedAtMs: nowMs - 10 * 60_000,
            utilization: {
              five_hour: null,
              seven_day: {
                utilization: 27,
                resets_at: new Date(nowMs + 5 * 24 * 3600_000).toISOString(),
              },
            },
          },
        }),
      );
      await writeFile(
        planUsageHistoryFile,
        JSON.stringify({
          samples: [{ t: nowMs - 24 * 3600_000, u: { sd: 4 } }],
        }),
      );
      const cacheWins = await Effect.runPromise(
        readClaude({ claudeJsonFile, planUsageHistoryFile }),
      );
      expect(cacheWins.source).toBe("claude-code-cache");
      expect(cacheWins.planType).toBe("Max 20x");
      expect(cacheWins.windows.find((w) => w.windowId === "weekly.all")?.usedPercent).toBe(27);

      // 2. Fresher desktop history (2m ago) beats older cache (6h ago), inheriting planType
      await writeFile(
        claudeJsonFile,
        JSON.stringify({
          oauthAccount: { organizationRateLimitTier: "default_claude_max_20x" },
          cachedUsageUtilization: {
            fetchedAtMs: nowMs - 6 * 3600_000,
            utilization: {
              five_hour: null,
              seven_day: {
                utilization: 27,
                resets_at: new Date(nowMs + 5 * 24 * 3600_000).toISOString(),
              },
            },
          },
        }),
      );
      await writeFile(
        planUsageHistoryFile,
        JSON.stringify({
          samples: [{ t: nowMs - 2 * 60_000, u: { fh: 18, sd: 31 } }],
        }),
      );
      const historyWins = await Effect.runPromise(
        readClaude({ claudeJsonFile, planUsageHistoryFile }),
      );
      expect(historyWins.source).toBe("claude-desktop-history");
      expect(historyWins.planType).toBe("Max 20x");
      expect(historyWins.windows.find((w) => w.windowId === "weekly.all")?.usedPercent).toBe(31);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("reads isolated <configDir>/.claude.json without bleeding default ~/.claude.json", async () => {
    const dir = await mkdtemp(join(tmpdir(), "kuota-claude-iso-cache-"));
    try {
      const noCache = await Effect.runPromise(readClaude({ configDir: dir }));
      expect(noCache.status).toBe("unauthenticated");
      expect(noCache.errorCode).toBe("AUTH_REQUIRED");

      const nowMs = Date.now();
      await writeFile(
        join(dir, ".claude.json"),
        JSON.stringify({
          oauthAccount: { organizationRateLimitTier: "default_claude_max_5x" },
          cachedUsageUtilization: {
            fetchedAtMs: nowMs - 60_000,
            utilization: {
              five_hour: {
                utilization: 12,
                resets_at: new Date(nowMs + 4 * 3600_000).toISOString(),
              },
              seven_day: {
                utilization: 33,
                resets_at: new Date(nowMs + 4 * 24 * 3600_000).toISOString(),
              },
            },
          },
        }),
      );
      const isolated = await Effect.runPromise(
        readClaude({ configDir: dir, accountId: "work", accountLabel: "Work" }),
      );
      expect(isolated.source).toBe("claude-code-cache");
      expect(isolated.planType).toBe("Max 5x");
      expect(isolated.accountId).toBe("work");
      expect(isolated.windows.find((w) => w.windowId === "session.5h")?.usedPercent).toBe(12);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("drops stale weekly.all samples (>7d old or past resetAt) in inferClaudePlanHistorySnapshot", () => {
    const nowMs = Date.parse("2026-12-01T19:00:00.000Z");
    const olderThan7d = inferClaudePlanHistorySnapshot(
      {
        samples: [
          { t: nowMs - 8 * 24 * 3600_000, u: { sd: 4, sn: 2 } },
        ],
      },
      nowMs,
    );
    expect(olderThan7d).toBeNull();

    // Sample within 7 days, but its inferred weekly renewal (Nov 29 18:00Z) has already passed
    const pastReset = inferClaudePlanHistorySnapshot(
      {
        samples: [
          { t: Date.parse("2026-11-22T18:00:00.000Z"), u: { fh: 0, sd: 68 } },
          { t: Date.parse("2026-11-22T19:00:00.000Z"), u: { fh: 0, sd: 2 } },
          { t: Date.parse("2026-11-27T03:00:00.000Z"), u: { fh: 0, sd: 41 } },
        ],
      },
      Date.parse("2026-11-30T12:00:00.000Z"),
    );
    expect(pastReset).toBeNull();
  });
});
