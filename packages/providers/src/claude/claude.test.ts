import { describe, expect, it } from "vitest";
import { Effect } from "effect";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseClaudeOAuthUsage, readClaude, extractClaudeOAuthToken } from "./index.js";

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
});
