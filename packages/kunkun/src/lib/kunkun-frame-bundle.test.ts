import { fileURLToPath } from "node:url";
import { build } from "vite-plus";
import { describe, expect, it } from "vitest";

/**
 * Regression guard for the Kunkun host locale bridge: a bare `import("@kunkunsh/api/frame")`
 * left in dist/ is unresolvable in Chromium and WebKit, so the standalone web build must
 * alias the specifier to the frame stub and never emit it.
 */
describe("standalone web build and @kunkunsh/api/frame", () => {
  it("emits no bare @kunkunsh/api/frame specifier into the bundle", async () => {
    const configFile = fileURLToPath(new URL("../../vite.config.ts", import.meta.url));
    const result = await build({
      configFile,
      logLevel: "silent",
      build: { write: false },
    });
    const outputs = Array.isArray(result) ? result : [result];
    const code = outputs
      .flatMap((output) => ("output" in output ? output.output : []))
      .flatMap((chunk) => (chunk.type === "chunk" ? [chunk.code] : []))
      .join("\n");

    expect(code.length).toBeGreaterThan(0);
    expect(code).not.toContain("@kunkunsh/api/frame");
  }, 120_000);
});
