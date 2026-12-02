import { existsSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vite-plus";
import tailwindcss from "@tailwindcss/vite";

const configDir = dirname(fileURLToPath(import.meta.url));
const stubFrame = resolve(configDir, "src/lib/kunkun-frame-stub.ts");

/**
 * `@kunkunsh/api/frame` resolves to the real SDK frame source only when kuota is built inside
 * a Kunkun checkout (kunkun-v2.1/vendors/kuota/packages/kunkun -> kunkun-v2.1/packages/api).
 * Otherwise (standalone kuota) it resolves to the stub, so no bare specifier reaches dist/.
 * KUOTA_KUNKUN_API_FRAME overrides the detection with an explicit frame entry file.
 */
function resolveKunkunFrame(): string {
  const override = process.env["KUOTA_KUNKUN_API_FRAME"];
  if (override !== undefined && override !== "") return resolve(configDir, override);

  const sdkRoot = resolve(configDir, "../../../../packages/api");
  const sdkPackageJson = resolve(sdkRoot, "package.json");
  if (existsSync(sdkPackageJson)) {
    try {
      const pkg = JSON.parse(readFileSync(sdkPackageJson, "utf8")) as { name?: unknown };
      if (pkg.name === "@kunkunsh/api") return resolve(sdkRoot, "src/frame/index.ts");
    } catch {
      // Unreadable package.json: treat as not embedded
    }
  }
  return stubFrame;
}

export default defineConfig({
  base: "./",
  plugins: [tailwindcss()],
  resolve: {
    alias: [{ find: /^@kunkunsh\/api\/frame$/, replacement: resolveKunkunFrame() }],
  },
});
