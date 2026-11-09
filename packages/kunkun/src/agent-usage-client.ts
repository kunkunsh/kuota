import {
  decodeAgentUsageSnapshotV1,
  type AgentUsageSnapshotV1,
} from "@kuota/core";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isDesktopRuntime(): boolean {
  return typeof window !== "undefined" &&
    ("__TAURI_INTERNALS__" in window || "__TAURI__" in window);
}

function validTimestamp(value: unknown): value is string {
  return typeof value === "string" &&
    /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?Z$/.test(value) &&
    Number.isFinite(Date.parse(value));
}

export function decodeAgentUsageEnvelope(value: unknown): AgentUsageSnapshotV1 | null {
  if (!isRecord(value) || value.schemaVersion !== 1 || !validTimestamp(value.generatedAt)) return null;
  const keys = Object.keys(value).sort();
  if (keys.length !== 3 || keys[0] !== "generatedAt" || keys[1] !== "schemaVersion" || keys[2] !== "snapshot") {
    return null;
  }
  const decoded = decodeAgentUsageSnapshotV1(value.snapshot);
  return decoded._tag === "Right" ? decoded.right : null;
}

async function invokeDesktop<T>(command: string, args: Record<string, unknown> = {}): Promise<T> {
  const { invoke } = await import("@tauri-apps/api/core");
  return invoke<T>(command, args);
}

export async function loadAgentUsageEnabled(): Promise<boolean> {
  let config: unknown;
  if (isDesktopRuntime()) {
    config = await invokeDesktop("get_user_config");
  } else {
    const response = await fetch("/api/config");
    if (!response.ok) throw new Error("Unable to read local configuration");
    config = await response.json();
  }
  return isRecord(config) && config.agentUsageEnabled === true;
}

export async function saveAgentUsageEnabled(enabled: boolean): Promise<void> {
  if (isDesktopRuntime()) {
    const current = await invokeDesktop<unknown>("get_user_config");
    await invokeDesktop("save_user_config", {
      config: { ...(isRecord(current) ? current : {}), agentUsageEnabled: enabled },
    });
    return;
  }

  const response = await fetch("/api/config", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ agentUsageEnabled: enabled }),
  });
  if (!response.ok) throw new Error("Unable to save local configuration");
}

export async function loadAgentUsageSnapshot(): Promise<AgentUsageSnapshotV1> {
  let envelope: unknown;
  if (isDesktopRuntime()) {
    envelope = await invokeDesktop("get_agent_usage");
  } else {
    const response = await fetch("/api/agents");
    if (!response.ok) throw new Error("Unable to read local agent usage");
    envelope = await response.json();
  }

  const snapshot = decodeAgentUsageEnvelope(envelope);
  if (snapshot === null) throw new Error("Invalid local agent usage response");
  return snapshot;
}

export async function clearAgentUsageArchive(): Promise<void> {
  let responseValue: unknown;
  if (isDesktopRuntime()) {
    responseValue = await invokeDesktop("clear_agent_usage");
  } else {
    const response = await fetch("/api/agents/clear", { method: "POST" });
    if (!response.ok) throw new Error("Unable to clear local agent usage");
    responseValue = await response.json();
  }
  if (!isRecord(responseValue) || responseValue.cleared !== true) {
    throw new Error("Local agent usage clear was not confirmed");
  }
}
