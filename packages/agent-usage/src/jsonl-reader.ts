/**
 * Streams complete JSONL records from trusted local agent paths.
 * The cursor retains only file identity, byte position, a content fingerprint, and oversize-line state.
 */
import { createHash } from "node:crypto";
import { open, stat } from "node:fs/promises";
import type { FileHandle } from "node:fs/promises";

const DEFAULT_CHUNK_BYTES = 256 * 1024;
const MAX_CHUNK_BYTES = 1024 * 1024;
const DEFAULT_MAX_LINE_BYTES = 32 * 1024 * 1024;
const MAX_LINE_BYTES = 32 * 1024 * 1024;
const FINGERPRINT_BYTES = 4096;

export const JSONL_READ_ERROR_CODES = ["FILE_MISSING", "NOT_REGULAR_FILE", "READ_FAILED", "INVALID_OPTIONS"] as const;
export type JsonlReadErrorCode = (typeof JSONL_READ_ERROR_CODES)[number];

export interface JsonlFileCursor {
  readonly identity: string | null;
  /** Byte offset after the last complete line, or the EOF position of an oversized line being skipped. */
  readonly offset: number;
  readonly fingerprint: string | null;
  readonly discardingOversize: boolean;
}

export interface JsonlReadOptions {
  readonly chunkBytes?: number;
  readonly maxLineBytes?: number;
  readonly includeLine?: (text: string) => boolean;
  readonly onRestart?: () => void;
}

export interface JsonlReadResult {
  readonly cursor: JsonlFileCursor;
  readonly invalidLines: number;
  readonly restarted: boolean;
}

export class AgentJsonlReadError extends Error {
  constructor(readonly code: JsonlReadErrorCode) {
    super(
      {
        FILE_MISSING: "Agent log file is unavailable",
        NOT_REGULAR_FILE: "Agent log source is not a regular file",
        READ_FAILED: "Agent log file could not be read",
        INVALID_OPTIONS: "Agent log reader options are invalid",
      }[code],
    );
    this.name = "AgentJsonlReadError";
  }
}

export function emptyJsonlCursor(): JsonlFileCursor {
  return { identity: null, offset: 0, fingerprint: null, discardingOversize: false };
}

function errnoCode(error: unknown): string | null {
  if (typeof error !== "object" || error === null || !("code" in error)) return null;
  return typeof error.code === "string" ? error.code : null;
}

function fileIdentity(device: number, inode: number): string {
  return `${device}:${inode}`;
}

async function readAt(handle: FileHandle, position: number, length: number): Promise<Buffer> {
  const buffer = Buffer.alloc(length);
  const { bytesRead } = await handle.read(buffer, 0, length, position);
  return buffer.subarray(0, bytesRead);
}

async function fingerprintAt(handle: FileHandle, offset: number): Promise<string> {
  const digest = createHash("sha256");
  digest.update(String(offset));
  const sampleLength = Math.min(offset, FINGERPRINT_BYTES);
  if (sampleLength > 0) {
    digest.update(await readAt(handle, 0, sampleLength));
    if (offset > sampleLength) {
      digest.update(await readAt(handle, offset - sampleLength, sampleLength));
    }
  }
  return digest.digest("hex");
}

function lineText(parts: readonly Buffer[], size: number): string {
  const joined = parts.length === 1 ? parts[0]! : Buffer.concat(parts, size);
  const content = joined.length > 0 && joined[joined.length - 1] === 0x0d ? joined.subarray(0, -1) : joined;
  return content.toString("utf8");
}

function validateOptions(options: JsonlReadOptions): { chunkBytes: number; maxLineBytes: number } {
  const chunkBytes = options.chunkBytes ?? DEFAULT_CHUNK_BYTES;
  const maxLineBytes = options.maxLineBytes ?? DEFAULT_MAX_LINE_BYTES;
  if (
    !Number.isSafeInteger(chunkBytes) ||
    chunkBytes < 1 ||
    chunkBytes > MAX_CHUNK_BYTES ||
    !Number.isSafeInteger(maxLineBytes) ||
    maxLineBytes < 1 ||
    maxLineBytes > MAX_LINE_BYTES
  ) {
    throw new AgentJsonlReadError("INVALID_OPTIONS");
  }
  return { chunkBytes, maxLineBytes };
}

/** Reads only complete bounded JSON lines, resuming at the last safe byte boundary. */
export async function readAppendedJsonl(
  path: string,
  cursor: JsonlFileCursor,
  onValue: (value: unknown) => void,
  options: JsonlReadOptions = {},
): Promise<JsonlReadResult> {
  const { chunkBytes, maxLineBytes } = validateOptions(options);
  let handle: FileHandle;
  try {
    handle = await open(path, "r");
  } catch (error) {
    throw new AgentJsonlReadError(errnoCode(error) === "ENOENT" ? "FILE_MISSING" : "READ_FAILED");
  }

  try {
    const before = await handle.stat();
    if (!before.isFile()) throw new AgentJsonlReadError("NOT_REGULAR_FILE");
    if (!Number.isSafeInteger(before.size)) throw new AgentJsonlReadError("READ_FAILED");

    const identity = fileIdentity(before.dev, before.ino);
    const cursorInRange = cursor.offset >= 0 && cursor.offset <= before.size;
    const fingerprintMatches = cursorInRange && (
      cursor.offset === 0 ||
      (cursor.fingerprint !== null && (await fingerprintAt(handle, cursor.offset)) === cursor.fingerprint));
    const restarted =
      (cursor.identity !== null && cursor.identity !== identity) ||
      !cursorInRange ||
      !fingerprintMatches;
    const startOffset = restarted ? 0 : cursor.offset;
    if (restarted) options.onRestart?.();
    let position = startOffset;
    let lineStart = startOffset;
    let discardingOversize = restarted ? false : cursor.discardingOversize;
    let pending: Buffer[] = [];
    let pendingBytes = 0;
    let invalidLines = 0;

    while (position < before.size) {
      const requested = Math.min(chunkBytes, before.size - position);
      const chunk = await readAt(handle, position, requested);
      if (chunk.length === 0) break;
      const chunkStart = position;
      position += chunk.length;
      let index = 0;

      while (index < chunk.length) {
        const newline = chunk.indexOf(0x0a, index);
        const end = newline < 0 ? chunk.length : newline;
        const part = chunk.subarray(index, end);

        if (!discardingOversize) {
          if (pendingBytes + part.length > maxLineBytes) {
            discardingOversize = true;
            pending = [];
            pendingBytes = 0;
          } else if (part.length > 0) {
            pending.push(part);
            pendingBytes += part.length;
          }
        }

        if (newline < 0) {
          index = chunk.length;
          continue;
        }

        if (discardingOversize) {
          invalidLines += 1;
        } else if (pendingBytes > 0) {
          try {
            const raw = lineText(pending, pendingBytes);
            if (!options.includeLine || options.includeLine(raw)) {
              const value: unknown = JSON.parse(raw);
              onValue(value);
            }
          } catch (error) {
            if (error instanceof SyntaxError) invalidLines += 1;
            else throw error;
          }
        }

        pending = [];
        pendingBytes = 0;
        discardingOversize = false;
        lineStart = chunkStart + newline + 1;
        index = newline + 1;
      }
    }

    const after = await stat(path).catch(() => null);
    if (
      after === null ||
      fileIdentity(after.dev, after.ino) !== identity ||
      after.size < position
    ) {
      return { cursor: emptyJsonlCursor(), invalidLines, restarted: true };
    }

    const safeOffset = discardingOversize ? position : pendingBytes > 0 ? lineStart : position;
    return {
      cursor: {
        identity,
        offset: safeOffset,
        fingerprint: await fingerprintAt(handle, safeOffset),
        discardingOversize,
      },
      invalidLines,
      restarted,
    };
  } catch (error) {
    if (error instanceof AgentJsonlReadError) throw error;
    throw new AgentJsonlReadError("READ_FAILED");
  } finally {
    await handle.close().catch(() => undefined);
  }
}
