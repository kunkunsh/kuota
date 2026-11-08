/**
 * Local coding-agent activity adapters and private archive.
 * This package is the trusted Node host layer; portable records and rollups live in `@kuota/core`.
 */
export * from "./jsonl-reader.js";
export * from "./readers/claude.js";
export * from "./readers/codex.js";
export type { AgentUsageLineResult, AgentUsageTurnTransition } from "./readers/common.js";
export * from "./store.js";
