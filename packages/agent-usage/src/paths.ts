/**
 * Resolves the fixed local storage locations used by supported coding agents.
 * Roots come only from documented process environment overrides or the current user's home.
 */
import { isAbsolute, join, resolve } from "node:path";

export interface AgentUsagePaths {
  readonly codexSessionDirectories: readonly string[];
  readonly claudeProjectsDirectory: string;
  readonly copilotSessionStateDirectory: string;
  readonly openCodeDatabasePath: string | null;
}

type AgentUsageEnvironment = Readonly<Record<string, string | undefined>>;

function configuredDirectory(environment: AgentUsageEnvironment, key: string, fallback: string): string {
  const value = environment[key]?.trim();
  return value === undefined || value.length === 0 ? fallback : resolve(value);
}

export function discoverAgentUsagePaths(
  homeDirectory: string,
  environment: AgentUsageEnvironment = process.env,
): AgentUsagePaths {
  const codexHome = configuredDirectory(environment, "CODEX_HOME", join(homeDirectory, ".codex"));
  const claudeHome = configuredDirectory(environment, "CLAUDE_CONFIG_DIR", join(homeDirectory, ".claude"));
  const copilotHome = configuredDirectory(environment, "COPILOT_HOME", join(homeDirectory, ".copilot"));
  const xdgDataHome = environment.XDG_DATA_HOME;
  const defaultOpenCodeData =
    xdgDataHome !== undefined && xdgDataHome.length > 0 && isAbsolute(xdgDataHome)
      ? join(xdgDataHome, "opencode")
      : join(homeDirectory, ".local", "share", "opencode");
  const configuredDatabase = environment.OPENCODE_DB?.trim();
  const openCodeDatabasePath =
    configuredDatabase === ":memory:"
      ? null
      : configuredDatabase === undefined || configuredDatabase.length === 0
        ? join(defaultOpenCodeData, "opencode.db")
        : resolve(defaultOpenCodeData, configuredDatabase);

  return {
    codexSessionDirectories: [join(codexHome, "sessions"), join(codexHome, "archived_sessions")],
    claudeProjectsDirectory: join(claudeHome, "projects"),
    copilotSessionStateDirectory: join(copilotHome, "session-state"),
    openCodeDatabasePath,
  };
}
