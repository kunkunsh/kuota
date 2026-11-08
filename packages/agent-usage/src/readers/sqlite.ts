/**
 * Reads a bounded allowlist of scalar values from OpenCode's local database.
 * The connection is read-only and SQL never returns message text or tool payloads.
 */
import { DatabaseSync } from "node:sqlite";
import { statSync } from "node:fs";

const SQLITE_ERROR_CODES = ["DATABASE_MISSING", "READ_FAILED", "UNSUPPORTED_SCHEMA"] as const;
export type AgentOpenCodeSqliteErrorCode = (typeof SQLITE_ERROR_CODES)[number];

const MAX_DATABASE_BYTES = 512 * 1024 * 1024;
const MAX_SESSION_ROWS = 10_000;
const MAX_MESSAGE_ROWS = 100_000;
const RETENTION_DAYS = 91;
const DAY_MS = 86_400_000;

export interface AgentOpenCodeSqliteSessionRow {
  readonly sessionId: unknown;
  readonly parentId: unknown;
  readonly directory: unknown;
  readonly modelId: unknown;
  readonly providerId: unknown;
  readonly timeCreated: unknown;
  readonly timeUpdated: unknown;
  readonly timeIdle: unknown;
  readonly costUsd: unknown;
  readonly inputTokens: unknown;
  readonly outputTokens: unknown;
  readonly reasoningTokens: unknown;
  readonly cacheReadTokens: unknown;
  readonly cacheWriteTokens: unknown;
}

export interface AgentOpenCodeSqliteMessageRow {
  readonly sessionId: unknown;
  readonly parentId: unknown;
  readonly directory: unknown;
  readonly messageId: unknown;
  readonly messageTimeCreated: unknown;
  readonly messageTimeUpdated: unknown;
  readonly modelId: unknown;
  readonly providerId: unknown;
  readonly inputTokens: unknown;
  readonly outputTokens: unknown;
  readonly reasoningTokens: unknown;
  readonly cacheReadTokens: unknown;
  readonly cacheWriteTokens: unknown;
  readonly costUsd: unknown;
}

export interface AgentOpenCodeSqliteReadResult {
  readonly schemaVersion: "v1" | "v2";
  readonly sessions: readonly AgentOpenCodeSqliteSessionRow[];
  readonly messages: readonly AgentOpenCodeSqliteMessageRow[];
  readonly truncated: boolean;
}

export class AgentOpenCodeSqliteError extends Error {
  constructor(readonly code: AgentOpenCodeSqliteErrorCode) {
    super(
      {
        DATABASE_MISSING: "OpenCode database is unavailable",
        READ_FAILED: "OpenCode database could not be read",
        UNSUPPORTED_SCHEMA: "OpenCode database schema is unsupported",
      }[code],
    );
    this.name = "AgentOpenCodeSqliteError";
  }
}

function errorCode(error: unknown): string | null {
  if (typeof error !== "object" || error === null || !("code" in error)) return null;
  return typeof error.code === "string" ? error.code : null;
}

function ensureDatabaseFile(path: string): void {
  try {
    const file = statSync(path);
    if (!file.isFile() || file.size > MAX_DATABASE_BYTES) throw new AgentOpenCodeSqliteError("READ_FAILED");
  } catch (error) {
    if (error instanceof AgentOpenCodeSqliteError) throw error;
    throw new AgentOpenCodeSqliteError(errorCode(error) === "ENOENT" ? "DATABASE_MISSING" : "READ_FAILED");
  }
}

/** Opens an existing database in read-only mode; exposed from this internal module for boundary tests. */
export function openAgentSqliteReadOnly(path: string): DatabaseSync {
  ensureDatabaseFile(path);
  try {
    return new DatabaseSync(path, { readOnly: true, allowExtension: false, defensive: true });
  } catch {
    throw new AgentOpenCodeSqliteError("READ_FAILED");
  }
}

function selectRows(database: DatabaseSync, sql: string, parameters: readonly number[] = []): readonly Record<string, unknown>[] {
  const statement = database.prepare(sql);
  try {
    return statement.all(...parameters);
  } finally {
    if ("close" in statement && typeof statement.close === "function") statement.close();
  }
}

function rowString(row: Record<string, unknown>, key: string): string | null {
  const value = row[key];
  return typeof value === "string" ? value : null;
}

function sessionRow(row: Record<string, unknown>): AgentOpenCodeSqliteSessionRow {
  return {
    sessionId: row.sessionId,
    parentId: row.parentId,
    directory: row.directory,
    modelId: row.modelId,
    providerId: row.providerId,
    timeCreated: row.timeCreated,
    timeUpdated: row.timeUpdated,
    timeIdle: row.timeIdle,
    costUsd: row.costUsd,
    inputTokens: row.inputTokens,
    outputTokens: row.outputTokens,
    reasoningTokens: row.reasoningTokens,
    cacheReadTokens: row.cacheReadTokens,
    cacheWriteTokens: row.cacheWriteTokens,
  };
}

function messageRow(row: Record<string, unknown>): AgentOpenCodeSqliteMessageRow {
  return {
    sessionId: row.sessionId,
    parentId: row.parentId,
    directory: row.directory,
    messageId: row.messageId,
    messageTimeCreated: row.messageTimeCreated,
    messageTimeUpdated: row.messageTimeUpdated,
    modelId: row.modelId,
    providerId: row.providerId,
    inputTokens: row.inputTokens,
    outputTokens: row.outputTokens,
    reasoningTokens: row.reasoningTokens,
    cacheReadTokens: row.cacheReadTokens,
    cacheWriteTokens: row.cacheWriteTokens,
    costUsd: row.costUsd,
  };
}

function tableNames(database: DatabaseSync): ReadonlySet<string> {
  const rows = selectRows(
    database,
    "SELECT name FROM sqlite_master WHERE type = 'table' AND name IN ('session_v2', 'session_message', 'session', 'message')",
  );
  return new Set(rows.flatMap((row) => {
    const name = rowString(row, "name");
    return name === null ? [] : [name];
  }));
}

function tableColumns(database: DatabaseSync, table: "session" | "session_v2" | "message" | "session_message"):
ReadonlySet<string> {
  const query = {
    session: "PRAGMA table_info(session)",
    session_v2: "PRAGMA table_info(session_v2)",
    message: "PRAGMA table_info(message)",
    session_message: "PRAGMA table_info(session_message)",
  }[table];
  const rows = selectRows(database, query);
  return new Set(rows.flatMap((row) => {
    const name = rowString(row, "name");
    return name === null ? [] : [name];
  }));
}

function requireColumns(actual: ReadonlySet<string>, required: readonly string[]): void {
  if (required.some((column) => !actual.has(column))) {
    throw new AgentOpenCodeSqliteError("UNSUPPORTED_SCHEMA");
  }
}

function sessionQuery(
  table: "session" | "session_v2",
  columns: ReadonlySet<string>,
): string {
  const parent = columns.has("parent_id") ? "parent_id" : "NULL";
  const model = columns.has("model")
    ? "CASE WHEN json_valid(model) THEN json_extract(model, '$.id') END"
    : "NULL";
  const provider = columns.has("model")
    ? "CASE WHEN json_valid(model) THEN json_extract(model, '$.providerID') END"
    : "NULL";
  const idle = columns.has("time_idle") ? "time_idle" : "NULL";
  return `
    SELECT id AS sessionId, ${parent} AS parentId, directory,
      ${model} AS modelId, ${provider} AS providerId,
      time_created AS timeCreated, time_updated AS timeUpdated, ${idle} AS timeIdle,
      cost AS costUsd, tokens_input AS inputTokens, tokens_output AS outputTokens,
      tokens_reasoning AS reasoningTokens, tokens_cache_read AS cacheReadTokens,
      tokens_cache_write AS cacheWriteTokens
    FROM ${table}
    ORDER BY time_updated DESC, id
    LIMIT ?
  `;
}

function messageQuery(
  sessionTable: "session" | "session_v2",
  messageTable: "message" | "session_message",
  modern: boolean,
): string {
  const role = modern
    ? "m.type"
    : "CASE WHEN json_valid(m.data) THEN COALESCE(json_extract(m.data, '$.type'), json_extract(m.data, '$.role')) END";
  const value = (path: string): string => `CASE WHEN json_valid(m.data) THEN json_extract(m.data, '${path}') END`;
  return `
    SELECT m.session_id AS sessionId, s.parent_id AS parentId, s.directory,
      m.id AS messageId, m.time_created AS messageTimeCreated, m.time_updated AS messageTimeUpdated,
      ${value("$.model.id")} AS modelId, ${value("$.model.providerID")} AS providerId,
      ${value("$.tokens.input")} AS inputTokens, ${value("$.tokens.output")} AS outputTokens,
      ${value("$.tokens.reasoning")} AS reasoningTokens, ${value("$.tokens.cache.read")} AS cacheReadTokens,
      ${value("$.tokens.cache.write")} AS cacheWriteTokens, ${value("$.cost")} AS costUsd
    FROM ${messageTable} AS m
    INNER JOIN ${sessionTable} AS s ON s.id = m.session_id
    WHERE ${role} = 'assistant' AND m.time_created >= ? AND length(m.data) <= 1048576
    ORDER BY m.time_created, m.id
    LIMIT ?
  `;
}

function readSchema(database: DatabaseSync): "v1" | "v2" {
  const tables = tableNames(database);
  if (tables.has("session_v2") && tables.has("session_message")) {
    const sessionColumns = tableColumns(database, "session_v2");
    const messageColumns = tableColumns(database, "session_message");
    requireColumns(sessionColumns, [
      "id", "parent_id", "directory", "time_created", "time_updated", "cost", "tokens_input", "tokens_output",
      "tokens_reasoning", "tokens_cache_read", "tokens_cache_write",
    ]);
    requireColumns(messageColumns, ["id", "session_id", "type", "time_created", "time_updated", "data"]);
    return "v2";
  }
  if (tables.has("session") && tables.has("message")) {
    const sessionColumns = tableColumns(database, "session");
    const messageColumns = tableColumns(database, "message");
    requireColumns(sessionColumns, [
      "id", "parent_id", "directory", "time_created", "time_updated", "cost", "tokens_input", "tokens_output",
      "tokens_reasoning", "tokens_cache_read", "tokens_cache_write",
    ]);
    requireColumns(messageColumns, ["id", "session_id", "time_created", "time_updated", "data"]);
    return "v1";
  }
  throw new AgentOpenCodeSqliteError("UNSUPPORTED_SCHEMA");
}

/** Returns only approved session counters and message usage fields from a 91-day window. */
export function readOpenCodeSqliteRows(path: string, now: Date): AgentOpenCodeSqliteReadResult {
  const database = openAgentSqliteReadOnly(path);
  try {
    const schemaVersion = readSchema(database);
    const sessionTable = schemaVersion === "v2" ? "session_v2" : "session";
    const messageTable = schemaVersion === "v2" ? "session_message" : "message";
    const sessionColumns = tableColumns(database, sessionTable);
    const sessions = selectRows(database, sessionQuery(sessionTable, sessionColumns), [MAX_SESSION_ROWS])
      .map(sessionRow);
    const messages = selectRows(
      database,
      messageQuery(sessionTable, messageTable, schemaVersion === "v2"),
      [now.getTime() - RETENTION_DAYS * DAY_MS, MAX_MESSAGE_ROWS],
    ).map(messageRow);
    return {
      schemaVersion,
      sessions,
      messages,
      truncated: sessions.length >= MAX_SESSION_ROWS || messages.length >= MAX_MESSAGE_ROWS,
    };
  } catch (error) {
    if (error instanceof AgentOpenCodeSqliteError) throw error;
    throw new AgentOpenCodeSqliteError("READ_FAILED");
  } finally {
    database.close();
  }
}
