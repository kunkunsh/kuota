import { readdir, readFile, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { Effect } from "effect";
import { makeUnavailableSnapshot, type QuotaSnapshot } from "@kuota/core";
import { parseCodexRateLimits, parseCodexSessionRateLimits } from "./protocol.js";
import { CodexTransportError, requestCodexRateLimits, type CodexRpcOptions } from "./transport.js";

export { parseCodexRateLimits, parseCodexSessionRateLimits } from "./protocol.js";
export {
  CodexTransportError,
  consumeCodexRateLimitResetCredit,
  requestCodexRateLimits,
  type CodexResetCreditOutcome,
  type CodexRpcOptions,
  type ConsumeCodexResetCreditOptions,
  type ConsumeCodexResetCreditResult,
} from "./transport.js";

/** Walks `<codexHome>/sessions` shallow-to-deep and picks the newest JSONL file containing `token_count`. */
export async function readLatestCodexSessionRateLimits(
  codexHome = join(homedir(), ".codex"),
): Promise<QuotaSnapshot | null> {
  const sessionsDir = join(codexHome, "sessions");
  const jsonlFiles: Array<{ path: string; mtimeMs: number }> = [];

  async function walk(dir: string, depth: number): Promise<void> {
    if (depth > 4) return;
    let entries;
    try {
      entries = await readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const full = join(dir, entry.name);
      if (entry.isDirectory()) {
        await walk(full, depth + 1);
      } else if (entry.isFile() && entry.name.endsWith(".jsonl")) {
        try {
          const st = await stat(full);
          jsonlFiles.push({ path: full, mtimeMs: st.mtimeMs });
        } catch {
          // ignore
        }
      }
    }
  }

  await walk(sessionsDir, 0);
  if (jsonlFiles.length === 0) return null;
  jsonlFiles.sort((a, b) => b.mtimeMs - a.mtimeMs);

  for (const file of jsonlFiles.slice(0, 6)) {
    try {
      const raw = await readFile(file.path, "utf8");
      const lines = raw.trim().split("\n");
      for (let i = lines.length - 1; i >= 0; i--) {
        const line = lines[i]?.trim();
        if (!line || !line.includes("rate_limits")) continue;
        try {
          const parsed = JSON.parse(line) as Record<string, unknown>;
          const payload = parsed.payload as Record<string, unknown> | undefined;
          const info = payload?.info as Record<string, unknown> | undefined;
          const rawLimits = payload?.rate_limits ?? info?.rate_limits;
          const ts =
            typeof parsed.timestamp === "string"
              ? new Date(parsed.timestamp)
              : new Date(file.mtimeMs);
          const snap = parseCodexSessionRateLimits(
            rawLimits,
            Number.isFinite(ts.getTime()) ? ts : new Date(file.mtimeMs),
          );
          if (snap) return snap;
        } catch {
          // ignore malformed line
        }
      }
    } catch {
      // ignore unreadable file
    }
  }
  return null;
}

export function readCodex(options: CodexRpcOptions = {}): Effect.Effect<QuotaSnapshot> {
  return Effect.promise(async () => {
    const withAccount = (snap: QuotaSnapshot): QuotaSnapshot => ({
      ...snap,
      ...(options.accountId ? { accountId: options.accountId } : {}),
      ...(options.accountLabel ? { accountLabel: options.accountLabel } : {}),
    });

    try {
      return withAccount(parseCodexRateLimits(await requestCodexRateLimits(options)));
    } catch (error) {
      const code = error instanceof CodexTransportError ? error.code : "UNKNOWN";
      const allowFallback =
        options.enableSessionFallback ??
        (options.binary === undefined || Boolean(options.codexHome));
      if (allowFallback) {
        const fallback = await readLatestCodexSessionRateLimits(
          options.codexHome ?? join(homedir(), ".codex"),
        );
        if (fallback) return withAccount(fallback);
      }
      return withAccount(
        makeUnavailableSnapshot(
          "codex",
          code,
          code === "BINARY_NOT_FOUND" ? "unsupported" : "unavailable",
        ),
      );
    }
  });
}
