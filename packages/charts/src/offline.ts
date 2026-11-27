// Reads the reproducible offline script without starting a bundler in the CLI.
import { gunzipSync } from "node:zlib";
import { compressed, sha256 } from "./offline-generated.js";

let source: string | undefined;
export function offlineScript() {
  source ??= gunzipSync(Buffer.from(compressed, "base64")).toString("utf8");
  return { source, sha256 };
}

export { renderChartSvg } from "./svg.js";
