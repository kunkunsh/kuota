import { appendFile, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { emptyJsonlCursor, readAppendedJsonl } from "./jsonl-reader.js";

async function withTempFile(run: (path: string) => Promise<void>): Promise<void> {
  const directory = await mkdtemp(join(tmpdir(), "kuota-jsonl-"));
  const path = join(directory, "session.jsonl");
  try {
    await run(path);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

describe("readAppendedJsonl", () => {
  it("streams complete JSON lines and counts malformed lines without stopping", async () => {
    await withTempFile(async (path) => {
      await writeFile(path, '{"n":1}\nnot-json\n{"n":2}\n');
      const values: unknown[] = [];
      const result = await readAppendedJsonl(path, emptyJsonlCursor(), (value) => values.push(value));

      expect(values).toEqual([{ n: 1 }, { n: 2 }]);
      expect(result.invalidLines).toBe(1);
      expect(result.cursor.offset).toBe((await readFile(path)).byteLength);
    });
  });

  it("re-reads an incomplete trailing line without persisting its bytes", async () => {
    await withTempFile(async (path) => {
      await writeFile(path, '{"type":"open"');
      const first = await readAppendedJsonl(path, emptyJsonlCursor(), () => {});
      expect(first.cursor.offset).toBe(0);
      expect(JSON.stringify(first.cursor)).not.toContain("open");

      await appendFile(path, '}\n');
      const values: unknown[] = [];
      const second = await readAppendedJsonl(path, first.cursor, (value) => values.push(value));
      expect(values).toEqual([{ type: "open" }]);
    });
  });

  it("discards an oversized partial line and resumes at the next line", async () => {
    await withTempFile(async (path) => {
      await writeFile(path, "x".repeat(40));
      const first = await readAppendedJsonl(path, emptyJsonlCursor(), () => {}, { maxLineBytes: 32 });
      expect(first.cursor.discardingOversize).toBe(true);
      expect(first.cursor.offset).toBe(40);
      expect(JSON.stringify(first.cursor)).not.toContain("x".repeat(10));

      await appendFile(path, '\n{"kept":true}\n');
      const values: unknown[] = [];
      const second = await readAppendedJsonl(path, first.cursor, (value) => values.push(value), {
        maxLineBytes: 32,
      });
      expect(second.invalidLines).toBe(1);
      expect(values).toEqual([{ kept: true }]);
    });
  });

  it("restarts after truncation and same-size content replacement", async () => {
    await withTempFile(async (path) => {
      await writeFile(path, '{"n":1}\n');
      const firstValues: unknown[] = [];
      const first = await readAppendedJsonl(path, emptyJsonlCursor(), (value) => firstValues.push(value));
      expect(firstValues).toEqual([{ n: 1 }]);

      await writeFile(path, '{"n":2}\n');
      const secondValues: unknown[] = [];
      const second = await readAppendedJsonl(path, first.cursor, (value) => secondValues.push(value));
      expect(second.restarted).toBe(true);
      expect(secondValues).toEqual([{ n: 2 }]);
    });
  });
});
