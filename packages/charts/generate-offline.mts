// Regenerates the checked-in, compressed offline entrypoint from the pinned dependencies.
import { execFileSync } from "node:child_process";
import { gunzipSync, gzipSync } from "node:zlib";
import { createHash } from "node:crypto";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { createRequire } from "node:module";

const directory = dirname(fileURLToPath(import.meta.url));
const output = mkdtempSync(join(tmpdir(), "kuota-offline-"));
try {
  const file = join(output, "boot-report.iife.js");
  execFileSync(
    "vp",
    [
      "pack",
      "src/boot-report.ts",
      "--platform",
      "browser",
      "--target",
      "es2022",
      "--format",
      "iife",
      "--minify",
      "--out-dir",
      output,
    ],
    { cwd: directory, stdio: "inherit" },
  );
  const require = createRequire(import.meta.url);
  const echartsManifest = require.resolve("echarts/package.json");
  const echartsRequire = createRequire(echartsManifest);
  const notices = [
    ["echarts", dirname(echartsManifest)],
    ["zrender", dirname(echartsRequire.resolve("zrender/package.json"))],
  ]
    .flatMap(([name, root]) => {
      return ["LICENSE", "NOTICE"].flatMap((file) => {
        try {
          return [`\n${name}/${file}\n${readFileSync(join(root, file), "utf8")}`];
        } catch {
          return [];
        }
      });
    })
    .join("\n")
    .replaceAll("*/", "* /");
  const source = `/*! ${notices}\n*/\n${readFileSync(file, "utf8")}`.replace(
    /<\/script/gi,
    "\\x3c/script",
  );
  const size = Buffer.byteLength(source);
  const budget = 750_000;
  if (size > budget) throw new Error(`Offline chart bundle exceeds ${budget} bytes: ${size}`);
  const hash = createHash("sha256").update(source).digest("base64");
  const destination = join(directory, "src/offline-generated.ts");
  if (process.argv.includes("--check")) {
    // zlib can use platform-specific headers or compression, even for identical source.
    const checkedIn = readFileSync(destination, "utf8");
    const packed = checkedIn.match(/export const compressed =\s*"([A-Za-z0-9+/=]+)";/)?.[1];
    if (!packed || !checkedIn.includes(`export const sha256 = "${hash}";`) ||
        gunzipSync(Buffer.from(packed, "base64")).toString("utf8") !== source) {
      throw new Error("Offline chart runtime must be regenerated.");
    }
  } else {
    const data = gzipSync(source, { level: 9 }).toString("base64");
    const module = `// Generated with bun --cwd packages/charts run generate:offline.\nexport const sha256 = "${hash}";\nexport const compressed =\n  "${data}";\n`;
    writeFileSync(destination, module);
  }
  console.log(`Offline chart runtime: ${size.toLocaleString("en-US")} bytes, sha256-${hash}`);
} finally {
  rmSync(output, { recursive: true, force: true });
}
