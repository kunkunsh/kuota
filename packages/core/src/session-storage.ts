// Shared inventory contract for local session-related filesystem statistics.
import { Schema } from "effect";
import { DURABILITY_PROVIDERS } from "./durability.js";

const Counter = Schema.Number.pipe(Schema.int(), Schema.nonNegative());

const counters = {
  allocatedBytes: Counter,
  logicalBytes: Counter,
  files: Counter,
};

const StorageGroup = Schema.Struct({
  ...counters,
  id: Schema.String,
  pathHint: Schema.String,
  category: Schema.Literal("session", "workspace", "support", "mixed"),
  status: Schema.Literal("ok", "missing", "partial", "skipped"),
  readErrors: Counter,
  symlinksSkipped: Counter,
  rootSymlink: Schema.optional(Schema.Boolean),
  mountsSkipped: Counter,
  months: Schema.Array(Schema.Struct({ ...counters, month: Schema.String })),
});

export const SessionStorageSchema = Schema.Struct({
  schemaVersion: Schema.Literal(1),
  generatedAt: Schema.String,
  providers: Schema.Array(Schema.Struct({
    ...counters,
    provider: Schema.Literal(...DURABILITY_PROVIDERS),
    groups: Schema.Array(StorageGroup),
  })),
});

export type SessionStorageReport = Schema.Schema.Type<typeof SessionStorageSchema>;
export type SessionStorageGroup = SessionStorageReport["providers"][number]["groups"][number];

const decodeReport = Schema.decodeUnknownOption(SessionStorageSchema);

export function decodeSessionStorageReport(value: unknown): SessionStorageReport | null {
  const report = decodeReport(value);
  return report._tag === "Some" ? report.value : null;
}

const UNITS = ["B", "KiB", "MiB", "GiB", "TiB", "PiB"];
const number = new Intl.NumberFormat("en-US", { maximumFractionDigits: 2 });

export function formatSessionStorageBytes(bytes: number): string {
  const exponent = bytes < 1024 ? 0 : Math.min(UNITS.length - 1, Math.floor(Math.log(bytes) / Math.log(1024)));
  return `${number.format(bytes / 1024 ** exponent)} ${UNITS[exponent]}`;
}
