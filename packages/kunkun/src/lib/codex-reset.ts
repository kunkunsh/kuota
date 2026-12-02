import { invokeTauri, isTauri } from "./tauri.js";

export type CodexResetOutcome = "reset" | "nothingToReset" | "noCredit" | "alreadyRedeemed";

export interface CodexResetResponse {
  outcome?: CodexResetOutcome;
  error?: { code?: string };
}

/** Consumes one Codex rate-limit reset credit via Tauri IPC or the local web server API. */
export async function consumeCodexResetCredit(options?: {
  accountId?: string | null;
}): Promise<CodexResetOutcome> {
  const args = options?.accountId ? { accountId: options.accountId } : {};
  if (isTauri()) {
    const res = await invokeTauri<CodexResetResponse>("consume_codex_reset_credit", args);
    if (res?.outcome) return res.outcome;
    throw new Error(res?.error?.code ?? "CODEX_RESET_FAILED");
  }
  const response = await fetch("/api/codex/reset-limit", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(args),
  });
  const data = (await response.json().catch(() => null)) as CodexResetResponse | null;
  if (!response.ok || !data?.outcome) {
    throw new Error(data?.error?.code ?? `HTTP ${response.status}`);
  }
  return data.outcome;
}

/** Formats a Codex rate-limit reset outcome for compact UI feedback. */
export function formatCodexResetOutcome(outcome: CodexResetOutcome, isZh: boolean): string {
  switch (outcome) {
    case "reset":
      return isZh ? "已重置限额" : "Rate limit reset!";
    case "nothingToReset":
      return isZh ? "当前无需重置" : "Nothing to reset";
    case "noCredit":
      return isZh ? "无可用重置次数" : "No reset credits available";
    case "alreadyRedeemed":
      return isZh ? "重置额度已使用" : "Reset credit already redeemed";
  }
}
