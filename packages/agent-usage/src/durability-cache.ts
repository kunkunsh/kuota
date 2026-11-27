// Disposable report cache. Keys are hashed and entries contain only parsed counters and evidence.
import { randomUUID } from "node:crypto";
import { mkdir, open, rename, unlink } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import type { ClaudeResetNotice, DurabilityProvider, DurabilityQuotaSample, DurabilityTurn } from "@kuota/core";
import { emptyJsonlCursor, readAppendedJsonl, type JsonlFileCursor } from "./jsonl-reader.js";
import { jsonObject } from "./readers/common.js";
import type { AgentUsageParserStateV1 } from "./store.js";

type CodexState = Pick<AgentUsageParserStateV1, "sessionKey" | "rootSessionKey" | "model" | "previousTotals">;
type Turn = readonly [
  id: string, at: string, model: number, session: number,
  input: number, cacheRead: number, cacheWrite: number, output: number, reasoning: number,
];
type Quota = readonly [
  at: string, window: string, usedPercent: number, resetAt: string | null, durationMs: number | null,
];

export interface CachedDurabilityFile {
  readonly key: string;
  readonly size: number;
  readonly modifiedMs: number;
  readonly cursor: JsonlFileCursor;
  readonly codexState: CodexState | null;
  readonly names: readonly string[];
  readonly exactTurns: readonly Turn[];
  readonly cumulativeTurns: readonly Turn[];
  readonly quota: readonly Quota[];
  readonly notices: readonly ClaudeResetNotice[];
  readonly invalidLines: number;
}

const CACHE_VERSION = 2;
const HEADER = JSON.stringify({ version: CACHE_VERSION });
const FILE_KEY_PREFIX = /^\{"key":"([a-f0-9]{64})",/;
type CacheIndex = Map<string, string | CachedDurabilityFile>;

export function packTurns(
  exact: ReadonlyMap<string, DurabilityTurn>, cumulative: ReadonlyMap<string, DurabilityTurn>,
): Pick<CachedDurabilityFile, "names" | "exactTurns" | "cumulativeTurns"> {
  const index = new Map<string, number>();
  function intern(value: string) {
    const existing = index.get(value);
    if (existing !== undefined) return existing;
    const position = index.size;
    index.set(value, position);
    return position;
  }
  const pack = (entries: ReadonlyMap<string, DurabilityTurn>): Turn[] =>
    [...entries].map(([id, turn]) => {
      const { input, cacheRead, cacheWrite, output, reasoning } = turn.tokens;
      return [id, turn.at, intern(turn.model), intern(turn.sessionKey ?? ""), input, cacheRead, cacheWrite, output, reasoning];
    });
  const exactTurns = pack(exact);
  const cumulativeTurns = pack(cumulative);
  return { names: [...index.keys()], exactTurns, cumulativeTurns };
}

export function unpackTurn(provider: DurabilityProvider, names: readonly string[], record: Turn): DurabilityTurn {
  const [, at, model, session, input, cacheRead, cacheWrite, output, reasoning] = record;
  return {
    provider, at, model: names[model]!, sessionKey: names[session]!,
    tokens: { input, cacheRead, cacheWrite, output, reasoning },
  };
}

export function packQuota(sample: DurabilityQuotaSample): Quota {
  return [sample.at, sample.windowId, sample.usedPercent, sample.resetAt, sample.durationMs];
}

export function unpackQuota([at, windowId, usedPercent, resetAt, durationMs]: Quota): DurabilityQuotaSample {
  return {
    provider: "codex", source: "codex-session", at, windowId, usedPercent, resetAt, durationMs,
    scope: null, epochId: null, startAt: null, semantics: "fixed",
  };
}

export async function readDurabilityCache(path: string | null): Promise<CacheIndex> {
  const entries: CacheIndex = new Map();
  if (path === null) return entries;
  let versionMatches = false;
  try {
    const read = await readAppendedJsonl(path, emptyJsonlCursor(), () => {}, {
      includeLine: (line) => {
        if (line === HEADER) versionMatches = true;
        // Index rows without materializing all cached token objects in memory.
        if (versionMatches) {
          const key = FILE_KEY_PREFIX.exec(line)?.[1];
          if (key) entries.set(key, line);
        }
        return false;
      },
    });
    if (read.restarted) entries.clear();
  } catch {
    entries.clear();
  }
  return entries;
}

const isFiniteNumber = (value: unknown) => typeof value === "number" && Number.isFinite(value);
const isCount = (value: unknown) => typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
const isStringOrNull = (value: unknown) => value === null || typeof value === "string";

export function decodeCachedFile(entry: string | CachedDurabilityFile | undefined): CachedDurabilityFile | undefined {
  if (typeof entry !== "string") return entry;
  try {
    const row = jsonObject(JSON.parse(entry));
    const cursor = jsonObject(row?.cursor);
    if (!row || !cursor || typeof row.key !== "string" || !isCount(row.size) || !isFiniteNumber(row.modifiedMs) ||
        typeof cursor.identity !== "string" || !isCount(cursor.offset) ||
        typeof cursor.fingerprint !== "string" || typeof cursor.discardingOversize !== "boolean" ||
        !Array.isArray(row.names) || !row.names.every((value) => typeof value === "string") ||
        !Array.isArray(row.exactTurns) || !Array.isArray(row.cumulativeTurns) ||
        !Array.isArray(row.quota) || !Array.isArray(row.notices) || !isCount(row.invalidLines)) return;
    const names = row.names;
    const turnValid = (record: unknown) =>
      Array.isArray(record) && record.length === 9 && typeof record[0] === "string" &&
      typeof record[1] === "string" && typeof names[record[2]] === "string" &&
      typeof names[record[3]] === "string" && isCount(record[4]) && isCount(record[5]) &&
      isCount(record[6]) && isCount(record[7]) && isCount(record[8]);
    if (!row.exactTurns.every(turnValid) || !row.cumulativeTurns.every(turnValid)) return;
    if (!row.quota.every((record) => Array.isArray(record) && record.length === 5 &&
        typeof record[0] === "string" && typeof record[1] === "string" && isFiniteNumber(record[2]) &&
        isStringOrNull(record[3]) && (record[4] === null || isCount(record[4])))) return;
    if (!row.notices.every((record) => {
      const notice = jsonObject(record);
      return typeof notice?.at === "string" && typeof notice.resetAt === "string" && typeof notice.windowId === "string";
    })) return;
    if (row.codexState !== null) {
      const state = jsonObject(row.codexState);
      if (!state || !isStringOrNull(state.sessionKey) || !isStringOrNull(state.rootSessionKey) || typeof state.model !== "string") return;
      const totals = jsonObject(state.previousTotals);
      if (state.previousTotals !== null && (!totals ||
          !["input", "cacheRead", "cacheWrite", "output", "reasoning"].every((name) => isCount(totals[name])))) return;
    }
    return row as unknown as CachedDurabilityFile;
  } catch {
    return;
  }
}

export async function writeDurabilityCache(path: string, files: CacheIndex) {
  const directory = dirname(path);
  const temporary = join(directory, `.${basename(path)}.${randomUUID()}`);
  try {
    await mkdir(directory, { recursive: true, mode: 0o700 });
    const handle = await open(temporary, "wx", 0o600);
    try {
      await handle.writeFile(HEADER + "\n");
      for (const file of files.values()) {
        await handle.writeFile((typeof file === "string" ? file : JSON.stringify(file)) + "\n");
      }
    } finally {
      await handle.close();
    }
    await rename(temporary, path);
  } catch {
    // The original transcripts remain authoritative when the cache is unavailable.
    await unlink(temporary).catch(() => undefined);
  }
}
