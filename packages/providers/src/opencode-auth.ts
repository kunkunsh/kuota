// Read legacy OpenCode API-key credentials only when explicitly enabled.
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

const aliases: Record<string, string> = { moonshot: "kimi", "moonshotai": "kimi", zai: "glm", "zhipuai": "glm", xai: "grok" };
export function parseOpenCodeKeys(data: unknown): Record<string, string> {
  if (!data || typeof data !== "object" || Array.isArray(data)) return {};
  const result: Record<string, string> = {};
  for (const [id, value] of Object.entries(data)) {
    if (!value || typeof value !== "object" || Array.isArray(value)) continue;
    const entry = value as Record<string, unknown>;
    if (entry.type === "api" && typeof entry.key === "string" && entry.key.trim()) result[aliases[id] ?? id] = entry.key.trim();
  }
  return result;
}
export function readOpenCodeKeys(env: Record<string, string | undefined> = process.env): Record<string, string> {
  const path = join(env.XDG_DATA_HOME || join(homedir(), ".local", "share"), "opencode", "auth.json");
  try { return parseOpenCodeKeys(JSON.parse(readFileSync(path, "utf8"))); } catch { return {}; }
}
