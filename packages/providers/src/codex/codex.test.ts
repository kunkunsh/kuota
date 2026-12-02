import { describe, expect, it } from "vitest";
import { Effect } from "effect";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseCodexRateLimits, parseCodexSessionRateLimits } from "./protocol.js";
import { readCodex } from "./index.js";
import { consumeCodexRateLimitResetCredit, requestCodexRateLimits } from "./transport.js";

describe("parseCodexRateLimits", () => {
  it("parses the primary and secondary Codex subscription windows with windowDurationMins", () => {
    const snapshot = parseCodexRateLimits(
      {
        rateLimits: {
          limitId: "codex",
          planType: "pro",
          primary: { usedPercent: 25, windowDurationMins: 300, resetsAt: 1794000000 },
          secondary: { usedPercent: 55, windowDurationMins: 10080, resetsAt: 1794500000 },
          credits: null,
        },
      },
      new Date("2026-11-05T12:00:00Z"),
    );
    expect(snapshot.provider).toBe("codex");
    expect(snapshot.status).toBe("ok");
    expect(snapshot.source).toBe("codex-app-server");
    expect(snapshot.windows).toEqual([
      {
        windowId: "primary",
        usedPercent: 25,
        remainingPercent: 75,
        resetAt: new Date(1794000000 * 1000).toISOString(),
        windowSeconds: 18000,
        durationSource: "provider",
        cadence: "session",
        scope: "all",
      },
      {
        windowId: "secondary",
        usedPercent: 55,
        remainingPercent: 45,
        resetAt: new Date(1794500000 * 1000).toISOString(),
        windowSeconds: 604800,
        durationSource: "provider",
        cadence: "weekly",
        scope: "all",
      },
    ]);
    expect(snapshot.planType).toBe("pro");
  });

  it("prefers rateLimitsByLimitId.codex when provided by newer Codex CLI", () => {
    const snapshot = parseCodexRateLimits({
      rateLimitsByLimitId: {
        codex: {
          planType: "pro",
          primary: { usedPercent: 12, windowDurationMins: 300, resetsAt: 1794000000 },
          secondary: { usedPercent: 80, windowDurationMins: 10080, resetsAt: 1794500000 },
        },
      },
    });
    expect(snapshot.status).toBe("ok");
    expect(snapshot.planType).toBe("pro");
    expect(snapshot.windows[1]?.windowId).toBe("secondary");
    expect(snapshot.windows[1]?.windowSeconds).toBe(604800);
    expect(snapshot.windows[1]?.durationSource).toBe("provider");
  });

  it("marks malformed percentage partial and unknown, not 0 remaining", () => {
    const snapshot = parseCodexRateLimits({
      rateLimits: { primary: { usedPercent: 135, resetsAt: null }, secondary: null },
    });
    expect(snapshot.status).toBe("partial");
    expect(snapshot.windows).toEqual([
      { windowId: "primary", usedPercent: null, remainingPercent: null, resetAt: null },
    ]);
  });

  it("returns unavailable when the server reports no rate limits", () => {
    const snapshot = parseCodexRateLimits({ rateLimits: null });
    expect(snapshot.status).toBe("unavailable");
    expect(snapshot.windows).toEqual([]);
    expect(snapshot.errorCode).toBe("NO_RATE_LIMITS");
  });

  it("does not infer usable quota when backend explicitly blocks ordinary usage", () => {
    const snapshot = parseCodexRateLimits({
      ordinaryUsageAllowed: false,
      rateLimits: { primary: { usedPercent: 7, resetsAt: null } },
    });
    expect(snapshot.status).toBe("partial");
    expect(snapshot.errorCode).toBe("ORDINARY_USAGE_BLOCKED");
    expect(snapshot.windows[0]?.remainingPercent).toBe(93);
  });
});

describe("requestCodexRateLimits", () => {
  it("initializes JSON-RPC, ignores notifications, and reads only the matching response", async () => {
    const server = [
      "let buffer = '';",
      "process.stdin.on('data', (chunk) => {",
      "  buffer += String(chunk);",
      "  for (;;) { const at = buffer.indexOf('\\n'); if (at < 0) break;",
      "    const line = buffer.slice(0, at); buffer = buffer.slice(at + 1);",
      "    const msg = JSON.parse(line);",
      "    if (msg.method === 'initialize') process.stdout.write(JSON.stringify({ id: msg.id, result: {} }) + '\\n');",
      "    if (msg.method === 'account/rateLimits/read') {",
      "      process.stdout.write(JSON.stringify({ method: 'account/rateLimits/updated', params: {} }) + '\\n');",
      "      process.stdout.write(JSON.stringify({ id: msg.id, result: { rateLimits: { primary: { usedPercent: 23, resetsAt: null } } } }) + '\\n');",
      "    }",
      "  }",
      "});",
    ].join("\n");

    const result = await requestCodexRateLimits({
      binary: process.execPath,
      args: ["-e", server],
      timeoutMs: 5_000,
    });
    expect(result).toEqual({ rateLimits: { primary: { usedPercent: 23, resetsAt: null } } });
  });

  it("times out rather than hanging when the server never responds", async () => {
    await expect(
      requestCodexRateLimits({
        binary: process.execPath,
        args: ["-e", "process.stdin.resume(); setInterval(() => {}, 1000);"],
        timeoutMs: 150,
      }),
    ).rejects.toMatchObject({ code: "TIMEOUT" });
  });

  it("returns a typed error for a missing binary without exposing OS internals", async () => {
    await expect(
      requestCodexRateLimits({ binary: "/this/kuota-binary-does-not-exist", timeoutMs: 500 }),
    ).rejects.toMatchObject({ code: "BINARY_NOT_FOUND" });
  });

  it("falls back to isolated CODEX_HOME session token_count logs and attaches account metadata", async () => {
    const codexHome = await mkdtemp(join(tmpdir(), "kuota-codex-home-"));
    try {
      const sessDir = join(codexHome, "sessions", "2026", "11", "27");
      await mkdir(sessDir, { recursive: true });
      await writeFile(
        join(sessDir, "rollout-test.jsonl"),
        JSON.stringify({
          timestamp: "2026-11-27T05:00:00.000Z",
          type: "event_msg",
          payload: {
            type: "token_count",
            rate_limits: {
              limit_id: "codex",
              plan_type: "pro",
              primary: { used_percent: 40, window_minutes: 300, resets_at: 1795750000 },
              secondary: { used_percent: 72, window_minutes: 10080, resets_at: 1796200000 },
              credits: { has_credits: true, unlimited: false, balance: "120.5" },
            },
          },
        }) + "\n",
      );

      const parsed = parseCodexSessionRateLimits({
        primary: { used_percent: 40, window_minutes: 300, resets_at: 1795750000 },
      });
      expect(parsed?.windows[0]?.windowSeconds).toBe(18000);

      const snap = await Effect.runPromise(
        readCodex({
          binary: "/this/kuota-binary-does-not-exist",
          codexHome,
          accountId: "work",
          accountLabel: "Work Pro",
        }),
      );
      expect(snap.source).toBe("codex-session-log");
      expect(snap.accountId).toBe("work");
      expect(snap.accountLabel).toBe("Work Pro");
      expect(snap.planType).toBe("pro");
      expect(snap.windows.map((w) => [w.windowId, w.remainingPercent, w.windowSeconds])).toEqual([
        ["primary", 60, 18000],
        ["secondary", 28, 604800],
      ]);
    } finally {
      await rm(codexHome, { recursive: true, force: true });
    }
  });
});

describe("consumeCodexRateLimitResetCredit", () => {
  it("completes initialize handshake and sends account/rateLimitResetCredit/consume", async () => {
    const server = [
      "let buffer = '';",
      "process.stdin.on('data', (chunk) => {",
      "  buffer += String(chunk);",
      "  for (;;) { const at = buffer.indexOf('\\n'); if (at < 0) break;",
      "    const line = buffer.slice(0, at); buffer = buffer.slice(at + 1);",
      "    const msg = JSON.parse(line);",
      "    if (msg.method === 'initialize') process.stdout.write(JSON.stringify({ id: msg.id, result: {} }) + '\\n');",
      "    if (msg.method === 'account/rateLimitResetCredit/consume') {",
      "      if (!msg.params?.idempotencyKey || msg.params?.creditId !== 'cred-123') {",
      "        process.stdout.write(JSON.stringify({ id: msg.id, error: { code: -32602, message: 'bad params' } }) + '\\n');",
      "        return;",
      "      }",
      "      process.stdout.write(JSON.stringify({ id: msg.id, result: { outcome: 'reset' } }) + '\\n');",
      "    }",
      "  }",
      "});",
    ].join("\n");

    const result = await consumeCodexRateLimitResetCredit({
      binary: process.execPath,
      args: ["-e", server],
      creditId: "cred-123",
      idempotencyKey: "idem-456",
      timeoutMs: 5_000,
    });
    expect(result).toEqual({ outcome: "reset" });
  });

  it("rejects unexpected outcome payloads with PROTOCOL_ERROR", async () => {
    const server = [
      "let buffer = '';",
      "process.stdin.on('data', (chunk) => {",
      "  buffer += String(chunk);",
      "  for (;;) { const at = buffer.indexOf('\\n'); if (at < 0) break;",
      "    const line = buffer.slice(0, at); buffer = buffer.slice(at + 1);",
      "    const msg = JSON.parse(line);",
      "    if (msg.method === 'initialize') process.stdout.write(JSON.stringify({ id: msg.id, result: {} }) + '\\n');",
      "    if (msg.method === 'account/rateLimitResetCredit/consume') {",
      "      process.stdout.write(JSON.stringify({ id: msg.id, result: { outcome: 'unknownOutcome' } }) + '\\n');",
      "    }",
      "  }",
      "});",
    ].join("\n");

    await expect(
      consumeCodexRateLimitResetCredit({
        binary: process.execPath,
        args: ["-e", server],
        timeoutMs: 5_000,
      }),
    ).rejects.toMatchObject({ code: "PROTOCOL_ERROR" });
  });
});
