/**
 * Owns the validated, local-only agent archive and cross-process update lock.
 * It stores normalized usage and opaque cursors, never source JSON or conversation text.
 */
import { randomUUID } from "node:crypto";
import { mkdir, open, readFile, readdir, rename, rm, stat } from "node:fs/promises";
import { join } from "node:path";
import { Either, Schema } from "effect";
import {
  AgentLiveSessionSchema,
  AgentModelIdSchema,
  AgentProjectBasenameSchema,
  AgentProviderIdSchema,
  AgentUsageCountSchema,
  AgentUsageOpaqueIdSchema,
  AgentUsageRecordSchema,
  AgentUsageTimestampSchema,
  AgentTokensSchema,
  type AgentLiveSession,
  type AgentProviderId,
  type AgentUsageRecord,
} from "@kuota/core";

export const AGENT_USAGE_RETENTION_DAYS = 91;
const DAY_MS = 86_400_000;
const DEFAULT_MAX_BYTES = 256 * 1024 * 1024;
const MAX_RECORDS = 500_000;
const MAX_CURSORS = 10_000;
const MAX_MODEL_TOTALS = 256;
const MAX_PENDING_IDS = 10_000;
const MAX_ACTIVE_SESSIONS = 1_000;
const MAX_TAIL_ROWS = 64;
const LOCK_RETRY_MS = 10;

const boundedArray = <A, I, R>(schema: Schema.Schema<A, I, R>, maximum: number) =>
  Schema.Array(schema).pipe(
    Schema.filter((values) => values.length <= maximum || `must contain at most ${maximum} entries`),
  );

const ModelTotalsSchema = Schema.Struct({
  model: AgentModelIdSchema,
  tokens: AgentTokensSchema,
});

export const AgentUsageParserStateV1Schema = Schema.Struct({
  sessionKey: Schema.NullOr(AgentUsageOpaqueIdSchema),
  rootSessionKey: Schema.NullOr(AgentUsageOpaqueIdSchema),
  project: AgentProjectBasenameSchema,
  model: AgentModelIdSchema,
  turnOpen: Schema.Boolean,
  startedAt: Schema.NullOr(AgentUsageTimestampSchema),
  lastActivityAt: Schema.NullOr(AgentUsageTimestampSchema),
  sawUsageRecords: Schema.Boolean,
  fast: Schema.Boolean,
  previousTotals: Schema.NullOr(AgentTokensSchema),
  modelTotals: boundedArray(ModelTotalsSchema, MAX_MODEL_TOTALS),
  pendingIds: boundedArray(AgentUsageOpaqueIdSchema, MAX_PENDING_IDS),
  activeSessions: boundedArray(AgentLiveSessionSchema, MAX_ACTIVE_SESSIONS),
  tailRowIds: boundedArray(AgentUsageCountSchema, MAX_TAIL_ROWS),
});
export type AgentUsageParserStateV1 = Schema.Schema.Type<typeof AgentUsageParserStateV1Schema>;

export const AgentUsageCursorV1Schema = Schema.Struct({
  sourceKey: AgentUsageOpaqueIdSchema,
  provider: AgentProviderIdSchema,
  identity: Schema.String.pipe(Schema.maxLength(160)),
  offset: AgentUsageCountSchema,
  modifiedAt: Schema.NullOr(AgentUsageTimestampSchema),
  fingerprint: AgentUsageOpaqueIdSchema,
  discardingOversize: Schema.Boolean,
  parserState: AgentUsageParserStateV1Schema,
});
export type AgentUsageCursorV1 = Schema.Schema.Type<typeof AgentUsageCursorV1Schema>;

export const AgentUsageArchiveV1Schema = Schema.Struct({
  schemaVersion: Schema.Literal(1),
  updatedAt: AgentUsageTimestampSchema,
  records: boundedArray(AgentUsageRecordSchema, MAX_RECORDS),
  cursors: boundedArray(AgentUsageCursorV1Schema, MAX_CURSORS),
});
export type AgentUsageArchiveV1 = Schema.Schema.Type<typeof AgentUsageArchiveV1Schema>;

const STORE_ERROR_CODES = [
  "INVALID_ARCHIVE",
  "LOCK_TIMEOUT",
  "STATE_TOO_LARGE",
  "STORE_READ_FAILED",
  "STORE_WRITE_FAILED",
] as const;
export type AgentUsageStoreErrorCode = (typeof STORE_ERROR_CODES)[number];

/** Stable store failures; messages never include raw files, paths, or parser input. */
export class AgentUsageStoreError extends Error {
  constructor(readonly code: AgentUsageStoreErrorCode) {
    super(
      {
        INVALID_ARCHIVE: "Agent usage archive is invalid",
        LOCK_TIMEOUT: "Agent usage archive is busy",
        STATE_TOO_LARGE: "Agent usage archive exceeds its size limit",
        STORE_READ_FAILED: "Agent usage archive could not be read",
        STORE_WRITE_FAILED: "Agent usage archive could not be written",
      }[code],
    );
    this.name = "AgentUsageStoreError";
  }
}

export interface AgentUsageStore {
  load(): Promise<AgentUsageArchiveV1>;
  transact(
    update: (current: AgentUsageArchiveV1) => Promise<AgentUsageArchiveV1>,
  ): Promise<AgentUsageArchiveV1>;
  clear(): Promise<void>;
}

export interface AgentUsageStoreOptions {
  readonly directory: string;
  readonly now?: () => Date;
  readonly maxBytes?: number;
  readonly staleLockMs?: number;
  readonly lockTimeoutMs?: number;
}

const decodeArchive = Schema.decodeUnknownEither(AgentUsageArchiveV1Schema, {
  onExcessProperty: "error",
});
const decodeRecord = Schema.decodeUnknownEither(AgentUsageRecordSchema, {
  onExcessProperty: "error",
});
const decodeCursor = Schema.decodeUnknownEither(AgentUsageCursorV1Schema, {
  onExcessProperty: "error",
});

export function emptyAgentUsageParserState(): AgentUsageParserStateV1 {
  return {
    sessionKey: null,
    rootSessionKey: null,
    project: "",
    model: "unknown",
    turnOpen: false,
    startedAt: null,
    lastActivityAt: null,
    sawUsageRecords: false,
    fast: false,
    previousTotals: null,
    modelTotals: [],
    pendingIds: [],
    activeSessions: [],
    tailRowIds: [],
  };
}

export function emptyAgentUsageArchive(now = new Date()): AgentUsageArchiveV1 {
  return { schemaVersion: 1, updatedAt: now.toISOString(), records: [], cursors: [] };
}

function errorCode(error: unknown): string | null {
  if (typeof error !== "object" || error === null || !("code" in error)) return null;
  return typeof error.code === "string" ? error.code : null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function processIsRunning(pid: number): boolean {
  if (!Number.isSafeInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    const code = errorCode(error);
    return code === "EPERM";
  }
}

function normalizeArchive(
  candidate: AgentUsageArchiveV1,
  now: Date,
  maxBytes: number,
): AgentUsageArchiveV1 {
  const raw = candidate as unknown;
  if (!isRecord(raw)) throw new AgentUsageStoreError("INVALID_ARCHIVE");
  const keys = Object.keys(raw).sort();
  if (
    keys.length !== 4 ||
    keys[0] !== "cursors" ||
    keys[1] !== "records" ||
    keys[2] !== "schemaVersion" ||
    keys[3] !== "updatedAt" ||
    raw.schemaVersion !== 1 ||
    !Array.isArray(raw.records) ||
    !Array.isArray(raw.cursors)
  ) {
    throw new AgentUsageStoreError("INVALID_ARCHIVE");
  }
  if (raw.records.length > MAX_RECORDS || raw.cursors.length > MAX_CURSORS) {
    throw new AgentUsageStoreError("STATE_TOO_LARGE");
  }
  const updatedAt = Schema.decodeUnknownEither(AgentUsageTimestampSchema)(raw.updatedAt);
  if (Either.isLeft(updatedAt)) throw new AgentUsageStoreError("INVALID_ARCHIVE");

  const cutoff = now.getTime() - AGENT_USAGE_RETENTION_DAYS * DAY_MS;
  const records = new Map<string, AgentUsageRecord>();
  for (const rawRecord of raw.records) {
    const decoded = decodeRecord(rawRecord);
    if (Either.isLeft(decoded)) throw new AgentUsageStoreError("INVALID_ARCHIVE");
    if (Date.parse(decoded.right.occurredAt) >= cutoff) records.set(decoded.right.id, decoded.right);
  }

  const cursors = new Map<string, AgentUsageCursorV1>();
  for (const rawCursor of raw.cursors) {
    const decoded = decodeCursor(rawCursor);
    if (Either.isLeft(decoded)) throw new AgentUsageStoreError("INVALID_ARCHIVE");
    const modifiedAt = decoded.right.modifiedAt === null ? NaN : Date.parse(decoded.right.modifiedAt);
    if (Number.isFinite(modifiedAt) && modifiedAt >= cutoff) {
      cursors.set(decoded.right.sourceKey, decoded.right);
    }
  }

  const normalized = {
    schemaVersion: 1 as const,
    updatedAt: now.toISOString(),
    records: [...records.values()].sort(
      (left, right) =>
        Date.parse(left.occurredAt) - Date.parse(right.occurredAt) || left.id.localeCompare(right.id),
    ),
    cursors: [...cursors.values()].sort((left, right) => left.sourceKey.localeCompare(right.sourceKey)),
  };
  if (Buffer.byteLength(JSON.stringify(normalized), "utf8") > maxBytes) {
    throw new AgentUsageStoreError("STATE_TOO_LARGE");
  }
  const decoded = decodeArchive(normalized);
  if (Either.isLeft(decoded)) throw new AgentUsageStoreError("INVALID_ARCHIVE");
  return decoded.right;
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export function createAgentUsageStore(options: AgentUsageStoreOptions): AgentUsageStore {
  const directory = options.directory;
  const archivePath = join(directory, "state.json");
  const lockPath = join(directory, ".lock");
  const recoveryPath = join(directory, ".lock-recovery");
  const now = options.now ?? (() => new Date());
  const maxBytes = options.maxBytes ?? DEFAULT_MAX_BYTES;
  const staleLockMs = options.staleLockMs ?? 60_000;
  const lockTimeoutMs = options.lockTimeoutMs ?? 15_000;
  let queue: Promise<unknown> = Promise.resolve();

  async function readArchive(): Promise<AgentUsageArchiveV1> {
    let contents: string;
    try {
      const fileInfo = await stat(archivePath);
      if (fileInfo.size > maxBytes) throw new AgentUsageStoreError("STATE_TOO_LARGE");
      contents = await readFile(archivePath, "utf8");
    } catch (error) {
      if (error instanceof AgentUsageStoreError) throw error;
      if (errorCode(error) === "ENOENT") return emptyAgentUsageArchive(now());
      throw new AgentUsageStoreError("STORE_READ_FAILED");
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(contents);
    } catch {
      throw new AgentUsageStoreError("INVALID_ARCHIVE");
    }
    const decoded = decodeArchive(parsed);
    if (Either.isLeft(decoded)) throw new AgentUsageStoreError("INVALID_ARCHIVE");
    return decoded.right;
  }

  async function removeStaleRecoveryGuard(): Promise<boolean> {
    const recoveryInfo = await stat(recoveryPath).catch(() => null);
    if (recoveryInfo === null || Date.now() - recoveryInfo.mtimeMs <= staleLockMs) return false;

    const before = await readFile(recoveryPath, "utf8").catch(() => null);
    if (before === null) return false;
    const [rawPid] = before.split(":", 1);
    if (processIsRunning(Number(rawPid))) return false;

    try {
      const currentInfo = await stat(recoveryPath);
      const current = await readFile(recoveryPath, "utf8");
      if (currentInfo.ino !== recoveryInfo.ino || current !== before) return false;
      await rm(recoveryPath, { force: true });
      return true;
    } catch {
      return false;
    }
  }

  async function removeStaleLock(): Promise<boolean> {
    const recoveryToken = `${process.pid}:${randomUUID()}`;
    let recoveryHandle: Awaited<ReturnType<typeof open>> | undefined;
    try {
      recoveryHandle = await open(recoveryPath, "wx", 0o600);
      await recoveryHandle.writeFile(recoveryToken);
      await recoveryHandle.sync();
      await recoveryHandle.close();
      recoveryHandle = undefined;
    } catch (error) {
      await recoveryHandle?.close().catch(() => undefined);
      if (errorCode(error) !== "EEXIST") {
        const current = await readFile(recoveryPath, "utf8").catch(() => null);
        if (current === recoveryToken) await rm(recoveryPath, { force: true }).catch(() => undefined);
      }
      return false;
    }

    try {
      const lockInfo = await stat(lockPath).catch(() => null);
      if (lockInfo === null || Date.now() - lockInfo.mtimeMs <= staleLockMs) return false;
      const before = await readFile(lockPath, "utf8").catch(() => null);
      if (before === null) return false;

      const [rawPid] = before.split(":", 1);
      if (processIsRunning(Number(rawPid))) return false;

      const currentInfo = await stat(lockPath);
      const current = await readFile(lockPath, "utf8");
      if (currentInfo.ino !== lockInfo.ino || current !== before) return false;
      await rm(lockPath, { force: true });
      return true;
    } catch {
      return false;
    } finally {
      const current = await readFile(recoveryPath, "utf8").catch(() => null);
      if (current === recoveryToken) await rm(recoveryPath, { force: true }).catch(() => undefined);
    }
  }

  async function withLock<T>(run: () => Promise<T>): Promise<T> {
    await mkdir(directory, { recursive: true, mode: 0o700 }).catch(() => {
      throw new AgentUsageStoreError("STORE_WRITE_FAILED");
    });

    const deadline = Date.now() + lockTimeoutMs;
    const token = randomUUID();
    for (;;) {
      const recoveryInfo = await stat(recoveryPath).catch(() => null);
      if (recoveryInfo !== null) {
        await removeStaleRecoveryGuard();
        if (await stat(recoveryPath).catch(() => null) !== null) {
          if (Date.now() >= deadline) throw new AgentUsageStoreError("LOCK_TIMEOUT");
          await delay(LOCK_RETRY_MS);
          continue;
        }
      }
      let lock: Awaited<ReturnType<typeof open>> | undefined;
      try {
        lock = await open(lockPath, "wx", 0o600);
        await lock.writeFile(`${process.pid}:${token}`);
        await lock.sync();
        await lock.close();
        break;
      } catch (error) {
        await lock?.close().catch(() => undefined);
        if (errorCode(error) !== "EEXIST") throw new AgentUsageStoreError("STORE_WRITE_FAILED");
        if (await removeStaleLock()) continue;
        if (Date.now() >= deadline) throw new AgentUsageStoreError("LOCK_TIMEOUT");
        await delay(LOCK_RETRY_MS);
      }
    }

    try {
      return await run();
    } finally {
      try {
        const contents = await readFile(lockPath, "utf8");
        if (contents === `${process.pid}:${token}`) await rm(lockPath, { force: true });
      } catch {
        // A crashed or recovered lock is already gone.
      }
    }
  }

  async function writeArchive(archive: AgentUsageArchiveV1): Promise<void> {
    const payload = JSON.stringify(archive);
    if (Buffer.byteLength(payload, "utf8") > maxBytes) throw new AgentUsageStoreError("STATE_TOO_LARGE");
    const temporaryPath = join(directory, `state-${randomUUID()}.tmp`);
    let handle;
    try {
      handle = await open(temporaryPath, "wx", 0o600);
      await handle.writeFile(payload, "utf8");
      await handle.sync();
      await handle.close();
      handle = undefined;
      await rename(temporaryPath, archivePath);
      const directoryHandle = await open(directory, "r").catch(() => null);
      if (directoryHandle) {
        await directoryHandle.sync().catch(() => undefined);
        await directoryHandle.close();
      }
    } catch {
      await handle?.close().catch(() => undefined);
      await rm(temporaryPath, { force: true }).catch(() => undefined);
      throw new AgentUsageStoreError("STORE_WRITE_FAILED");
    }
  }

  return {
    load: () => readArchive(),
    transact(update) {
      const run = queue.then(() =>
        withLock(async () => {
          const current = await readArchive();
          const candidate = await update(current);
          if (candidate === current) return current;
          const normalized = normalizeArchive(candidate, now(), maxBytes);
          await writeArchive(normalized);
          return normalized;
        }),
      );
      queue = run.then(
        () => undefined,
        () => undefined,
      );
      return run;
    },
    clear() {
      const run = queue.then(() =>
        withLock(async () => {
          await rm(archivePath, { force: true });
          for (const name of await readdir(directory)) {
            if (/^state-[0-9a-f-]+\.tmp$/.test(name)) await rm(join(directory, name), { force: true });
          }
        }),
      );
      queue = run.then(
        () => undefined,
        () => undefined,
      );
      return run;
    },
  };
}
