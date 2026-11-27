// Defines the Cold Obsidian palette shared by both report hosts.
export const theme = {
  bg: "#0c0d10",
  surface: "#14161b",
  raised: "#1a1d24",
  track: "#262a33",
  grid: "#22252e",
  axis: "#363a46",
  text: "#eef1f6",
  text2: "#a9b0bf",
  muted: "#7c8494",
  codex: "#7481ee",
  antigravity: "#17a58d",
  claude: "#cc6844",
  good: "#30d158",
  warn: "#ff9f0a",
  crit: "#ff453a",
} as const;

export const reportColors = Object.entries(theme)
  .map(([name, value]) => `--q-report-${name}:${value}`)
  .join(";");

export const providerNames = {
  codex: "Codex",
  antigravity: "Antigravity",
  claude: "Claude",
} as const;
export const providers = ["codex", "antigravity", "claude"] as const;

export function tint(color: string, strength: number): string {
  const source = Number.parseInt(color.slice(1), 16);
  const surface = Number.parseInt(theme.surface.slice(1), 16);
  const components = [16, 8, 0].map((offset) =>
    Math.round(
      ((source >> offset) & 255) * strength + ((surface >> offset) & 255) * (1 - strength),
    ),
  );
  return `rgb(${components.join(",")})`;
}
