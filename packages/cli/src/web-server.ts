import { readCredits, recordCreditSnapshots } from "./credits-service.js";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { Server } from "node:http";
import { readFile, stat } from "node:fs/promises";
import { join, extname, dirname } from "node:path";
import { homedir } from "node:os";
import { fileURLToPath } from "node:url";
import { execFile } from "node:child_process";
import { Effect } from "effect";
import { createAgentUsageService, readSessionStorage, type AgentUsageService } from "@kuota/agent-usage";
import {
  aggregateQuota,
  createDefaultPortfolio,
  normalizeDurabilityDays,
  type DurabilityRange,
  type QuotaHorizon,
  type WeightMode,
} from "@kuota/core";
import {
  CodexTransportError,
  MULTI_ACCOUNT_PROVIDERS,
  PROVIDER_METADATA,
  builtInProviders,
  consumeCodexRateLimitResetCredit,
  defaultAccountDir,
  parseConfigPatch,
  readAll,
  readAllWithAccounts,
  readAntigravity,
  readConfigSync,
  removeConfiguredAccount,
  sanitizeAccountId,
  upsertConfiguredAccount,
  writeConfig,
  type MultiAccountProviderId,
  type QuotaProvider,
} from "@kuota/providers";
import { collectSnapshots, queryHistory, queryForecasts } from "./history-service.js";
import { defaultInsightsPath, loadDurability, loadDurabilityInsights } from "./durability-service.js";
import { renderDurabilityHtml } from "./durability-html.js";
import { parseCheckpointSince, readCheckpoints, readDrift, takeCheckpoints } from "./checkpoint-service.js";
import type { CliOutput } from "./commands.js";

const MIME_TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".mjs": "application/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".svg": "image/svg+xml",
  ".ico": "image/x-icon",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".ttf": "font/ttf",
};

export interface WebServerOptions {
  port?: number;
  host?: string;
  open?: boolean;
  durability?: boolean;
}

function defaultAgentUsageService(): AgentUsageService {
  const homeDirectory = homedir();
  const config = readConfigSync();
  return createAgentUsageService({
    homeDirectory,
    dataDirectory: join(homeDirectory, ".kuota", "agent-usage"),
    enabled: config.agentUsageEnabled === true,
  });
}

async function findWebDir(): Promise<string | null> {
  const currentDir = dirname(fileURLToPath(import.meta.url));
  const candidates = [
    ...(process.argv[1]?.startsWith("/$bunfs/") ? [join(dirname(process.execPath), "web")] : []),
    // Next to bundled dist: dist/web
    join(currentDir, "web"),
    // In monorepo development: packages/kunkun/dist
    join(currentDir, "..", "..", "kunkun", "dist"),
    // Direct from cwd
    join(process.cwd(), "packages", "kunkun", "dist"),
    join(process.cwd(), "dist", "web"),
  ];

  for (const candidate of candidates) {
    try {
      const s = await stat(candidate);
      if (s.isDirectory()) {
        const indexFile = join(candidate, "index.html");
        const idx = await stat(indexFile);
        if (idx.isFile()) return candidate;
      }
    } catch {
      // Continue checking next candidate
    }
  }
  return null;
}

function openBrowser(url: string): void {
  try {
    if (process.platform === "darwin") {
      execFile("open", [url], () => {});
    } else if (process.platform === "win32") {
      execFile("cmd", ["/c", "start", url], () => {});
    } else {
      execFile("xdg-open", [url], () => {});
    }
  } catch {
    // Non-fatal if browser cannot be launched
  }
}

function hasTrustedOrigin(req: IncomingMessage): boolean {
  const origin = req.headers.origin;
  if (origin === undefined) return true;
  if (typeof origin !== "string" || origin === "null" || req.headers.host === undefined)
    return false;
  try {
    const originUrl = new URL(origin);
    const requestUrl = new URL(`http://${req.headers.host}`);
    const localHost = ["localhost", "127.0.0.1", "::1", "[::1]"].includes(
      originUrl.hostname.toLowerCase(),
    );
    return originUrl.protocol === "http:" && localHost && originUrl.origin === requestUrl.origin;
  } catch {
    return false;
  }
}

function isLocalApiRequest(req: IncomingMessage, url: URL): boolean {
  return ["127.0.0.1", "::1", "::ffff:127.0.0.1"].includes(req.socket.remoteAddress ?? "") &&
    ["127.0.0.1", "[::1]", "localhost"].includes(url.hostname) &&
    req.headers["sec-fetch-site"] !== "cross-site";
}

const MAX_API_BODY_BYTES = 64 * 1024;

function readApiBody(req: IncomingMessage, res: ServerResponse): Promise<string | null> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let bytes = 0;
    const rejectSize = () => {
      res.writeHead(413, { "Content-Type": "application/json", Connection: "close" });
      res.end(JSON.stringify({ error: { code: "REQUEST_TOO_LARGE" } }));
      resolve(null);
    };
    if (Number(req.headers["content-length"]) > MAX_API_BODY_BYTES) {
      req.resume();
      rejectSize();
      return;
    }
    req.on("data", (chunk: Buffer) => {
      if (bytes > MAX_API_BODY_BYTES) return;
      bytes += chunk.length;
      if (bytes > MAX_API_BODY_BYTES) {
        chunks.length = 0;
        rejectSize();
      } else chunks.push(chunk);
    });
    req.once("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    req.once("error", reject);
  });
}

export async function createWebServer(
  output: CliOutput = {
    writeStdout: (m) => process.stdout.write(`${m}\n`),
    writeStderr: (m) => process.stderr.write(`${m}\n`),
  },
  providersArg?: readonly QuotaProvider[],
  agentUsageService?: AgentUsageService,
  reportEnabled = false,
): Promise<Server> {
  const providers = providersArg ?? builtInProviders();
  const readSnapshots = (ids: readonly string[]) =>
    providersArg ? readAll(ids, providers) : readAllWithAccounts(ids, providers);
  const webDir = await findWebDir();
  let cachedEnvelope: { data: string; expiresAt: number } | null = null;

  const durabilityCache = new Map<DurabilityRange, { expiresAt: number; result: ReturnType<typeof loadDurability> }>();
  const cachedDurability = (days: DurabilityRange) => {
    for (const [key, entry] of durabilityCache) {
      if (entry.expiresAt <= Date.now()) durabilityCache.delete(key);
    }
    const previous = durabilityCache.get(days);
    if (previous && previous.expiresAt > Date.now()) return previous.result;
    if ([...durabilityCache.values()].filter((entry) => entry.expiresAt === Infinity).length >= 2) {
      return Promise.reject(new Error("Usage history scan already in progress"));
    }
    while (durabilityCache.size >= 4) {
      const oldest = [...durabilityCache].find(([, entry]) => entry.expiresAt !== Infinity);
      if (!oldest) break;
      durabilityCache.delete(oldest[0]);
    }
    const entry = { expiresAt: Infinity, result: loadDurability(days) };
    durabilityCache.set(days, entry);
    void entry.result.then(() => {
      entry.expiresAt = Date.now() + 60_000;
    }, () => { if (durabilityCache.get(days) === entry) durabilityCache.delete(days); });
    return entry.result;
  };

  let storageCache: { expiresAt: number; result: Awaited<ReturnType<typeof readSessionStorage>> } | undefined;
  let storageScan: ReturnType<typeof readSessionStorage> | undefined;
  const cachedStorage = () => {
    if (!storageScan && (!storageCache || storageCache.expiresAt <= Date.now())) {
      storageScan = readSessionStorage();
      void storageScan.then((result) => {
        storageCache = { result, expiresAt: Date.now() + 5 * 60_000 };
        storageScan = undefined;
      }, () => { storageScan = undefined; });
    }
    return storageCache?.result ?? storageScan;
  };

  const canReadDurability = () => reportEnabled || readConfigSync().agentUsageEnabled === true;

  const server = createServer(async (req: IncomingMessage, res: ServerResponse) => {
    if (!hasTrustedOrigin(req)) {
      res.writeHead(403, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: { code: "ORIGIN_NOT_ALLOWED" } }));
      return;
    }

    let url: URL;
    try {
      if (!req.url?.startsWith("/") || req.url.startsWith("//")) throw new Error("Invalid request target");
      url = new URL(req.url, `http://${req.headers.host || "localhost"}`);
    } catch {
      res.writeHead(400).end();
      return;
    }
    const pathname = url.pathname;
    if ((pathname === "/api" || pathname.startsWith("/api/")) && !isLocalApiRequest(req, url)) {
      res.writeHead(403, { "Content-Type": "application/json", "Cache-Control": "no-store" });
      res.end(JSON.stringify({ error: { code: "LOCAL_REQUEST_REQUIRED" } }));
      return;
    }
    if (req.method === "OPTIONS") {
      res.writeHead(204);
      res.end();
      return;
    }

    // API Routes
    if (pathname === "/api/health") {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ status: "ok", timestamp: new Date().toISOString() }));
      return;
    }

    if (pathname === "/api/storage") {
      const headers = { "Content-Type": "application/json", "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" };
      if (req.method !== "GET") {
        res.writeHead(405, { ...headers, Allow: "GET, OPTIONS" });
        res.end(JSON.stringify({ error: { code: "METHOD_NOT_ALLOWED" } }));
        return;
      }
      try {
        const result = JSON.stringify(await cachedStorage());
        res.writeHead(200, headers);
        res.end(result);
      } catch {
        res.writeHead(503, headers);
        res.end(JSON.stringify({ error: { code: "STORAGE_UNAVAILABLE" } }));
      }
      return;
    }

    if (pathname === "/api/durability") {
      const json = { "Content-Type": "application/json", "Cache-Control": "no-store" };
      const reject = (status: number, code: string, extra = {}) => {
        res.writeHead(status, { ...json, ...extra });
        res.end(JSON.stringify({ error: { code } }));
      };
      if (req.method !== "GET") {
        reject(405, "METHOD_NOT_ALLOWED", { Allow: "GET, OPTIONS" });
        return;
      }
      const days = normalizeDurabilityDays(url.searchParams.get("days"));
      if (days === null) {
        reject(400, "INVALID_DAYS");
        return;
      }
      if (!canReadDurability()) {
        durabilityCache.clear();
        reject(403, "DURABILITY_DISABLED");
        return;
      }
      try {
        const [data, sidecar] = await Promise.all([
          cachedDurability(days), loadDurabilityInsights(defaultInsightsPath()),
        ]);
        if (!canReadDurability()) {
          durabilityCache.clear();
          reject(403, "DURABILITY_DISABLED");
          return;
        }
        const report = { ...data, insights: sidecar.insights };
        if (url.searchParams.get("format") === "html") {
          const download = url.searchParams.get("download") === "1";
          const [checkpoints, drift, storage, credits] = await Promise.all([
            readCheckpoints({ since: days === "all" ? "all" : `${days}d` }), readDrift(), cachedStorage(), readCredits(undefined, days === "all" ? "all" : `${days}d`),
          ]);
          if (!canReadDurability()) { reject(403, "DURABILITY_DISABLED"); return; }
          const body = renderDurabilityHtml(report, { checkpoints: checkpoints.checkpoints, drift, storage, credits: credits.records });
          res.writeHead(200, {
            "Content-Type": "text/html; charset=utf-8",
            "Cache-Control": "no-store",
            "Content-Security-Policy": "frame-ancestors 'self'",
            ...(download ? { "Content-Disposition": 'attachment; filename="quota-durability-dashboard.html"' } : {}),
          });
          res.end(body);
        } else {
          res.writeHead(200, json);
          res.end(JSON.stringify(report));
        }
      } catch {
        reject(503, "DURABILITY_UNAVAILABLE");
      }
      return;
    }

    if (pathname === "/api/checkpoints" || pathname === "/api/drift" || pathname === "/api/checkpoint") {
      const method = pathname === "/api/checkpoint" ? "POST" : "GET";
      const headers = { "Content-Type": "application/json", "Cache-Control": "no-store" };
      const reject = (status: number, code: string, extra = {}) => {
        res.writeHead(status, { ...headers, ...extra }).end(JSON.stringify({ error: { code } }));
      };
      if (req.method !== method) { reject(405, "METHOD_NOT_ALLOWED", { Allow: `${method}, OPTIONS` }); return; }
      if (!canReadDurability()) { reject(403, "DURABILITY_DISABLED"); return; }
      const since = url.searchParams.get("since") ?? undefined;
      if (pathname === "/api/checkpoints") {
        try { parseCheckpointSince(since); }
        catch { reject(400, "INVALID_CHECKPOINT_SINCE"); return; }
      }
      try {
        if (method === "POST") {
          if (await readApiBody(req, res) === null) return;
          if (!canReadDurability()) { reject(403, "DURABILITY_DISABLED"); return; }
        }
        const data = pathname === "/api/checkpoints" ? await readCheckpoints({ since })
          : pathname === "/api/drift" ? await readDrift() : await takeCheckpoints({ authorized: canReadDurability });
        if (!canReadDurability()) { reject(403, "DURABILITY_DISABLED"); return; }
        res.writeHead(200, headers).end(JSON.stringify(data));
      } catch (error) {
        if ((error as Error).message === "DURABILITY_DISABLED") reject(403, "DURABILITY_DISABLED");
        else reject(503, "CHECKPOINTS_UNAVAILABLE");
      }
      return;
    }

    if (pathname === "/api/agents") {
      if (req.method !== "GET") {
        res.writeHead(405, { "Content-Type": "application/json", Allow: "GET, OPTIONS" });
        res.end(JSON.stringify({ error: { code: "METHOD_NOT_ALLOWED" } }));
        return;
      }
      try {
        const snapshot = await (agentUsageService ?? defaultAgentUsageService()).read();
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ schemaVersion: 1, generatedAt: snapshot.generatedAt, snapshot }));
      } catch {
        res.writeHead(503, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            schemaVersion: 1,
            generatedAt: new Date().toISOString(),
            error: { code: "AGENT_USAGE_UNAVAILABLE" },
          }),
        );
      }
      return;
    }

    if (pathname === "/api/agents/clear") {
      if (req.method !== "POST") {
        res.writeHead(405, { "Content-Type": "application/json", Allow: "POST, OPTIONS" });
        res.end(JSON.stringify({ error: { code: "METHOD_NOT_ALLOWED" } }));
        return;
      }
      try {
        await (agentUsageService ?? defaultAgentUsageService()).clear();
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            schemaVersion: 1,
            generatedAt: new Date().toISOString(),
            cleared: true,
          }),
        );
      } catch {
        res.writeHead(500, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            schemaVersion: 1,
            generatedAt: new Date().toISOString(),
            error: { code: "AGENT_USAGE_UNAVAILABLE" },
          }),
        );
      }
      return;
    }

    if (pathname === "/api/config") {
      if (req.method === "GET") {
        const config = readConfigSync();
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify(config));
        return;
      }

      if (req.method === "POST") {
        try {
          const body = await readApiBody(req, res);
          if (body === null) return;
          let parsed: unknown;
          try {
            parsed = JSON.parse(body || "{}");
          } catch {
            res.writeHead(400, { "Content-Type": "application/json" });
            res.end(JSON.stringify({ error: { code: "INVALID_CONFIG" } }));
            return;
          }
          const config = parseConfigPatch(parsed);
          if (config === null) {
            res.writeHead(400, { "Content-Type": "application/json" });
            res.end(JSON.stringify({ error: { code: "INVALID_CONFIG" } }));
            return;
          }
          const updated = await writeConfig(config);
          cachedEnvelope = null; // Invalidate cached telemetry
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ success: true, config: updated }));
        } catch {
          res.writeHead(400, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ error: { code: "CONFIG_WRITE_FAILED" } }));
        }
        return;
      }
    }

    if (pathname === "/api/accounts") {
      if (req.method === "GET") {
        const cfg = readConfigSync();
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            schemaVersion: 1,
            accounts: cfg.accounts ?? [],
            activeAntigravityAccountId: cfg.activeAntigravityAccountId ?? null,
          }),
        );
        return;
      }
      if (req.method === "POST") {
        try {
          const body = await readApiBody(req, res);
          if (body === null) return;
          const parsed = JSON.parse(body || "{}") as Record<string, unknown>;
          const provider = String(parsed.provider || "");
          const id = String(parsed.id || parsed.label || "");
          if (!(MULTI_ACCOUNT_PROVIDERS as readonly string[]).includes(provider) || !id.trim()) {
            res.writeHead(400, { "Content-Type": "application/json" });
            res.end(JSON.stringify({ error: { code: "INVALID_ACCOUNT" } }));
            return;
          }
          const result = await upsertConfiguredAccount({
            provider: provider as MultiAccountProviderId,
            id,
            label: typeof parsed.label === "string" ? parsed.label : undefined,
            dir: typeof parsed.dir === "string" ? parsed.dir : undefined,
            monthlyPriceUsd:
              typeof parsed.monthlyPriceUsd === "number" ? parsed.monthlyPriceUsd : undefined,
            billingDay: typeof parsed.billingDay === "number" ? parsed.billingDay : undefined,
            included: typeof parsed.included === "boolean" ? parsed.included : undefined,
          });
          cachedEnvelope = null;
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ success: true, ...result }));
        } catch {
          res.writeHead(400, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ error: { code: "ACCOUNT_WRITE_FAILED" } }));
        }
        return;
      }
      if (req.method === "DELETE") {
        const provider = url.searchParams.get("provider") || "";
        const id = url.searchParams.get("id") || "";
        if (!(MULTI_ACCOUNT_PROVIDERS as readonly string[]).includes(provider) || !id.trim()) {
          res.writeHead(400, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ error: { code: "INVALID_ACCOUNT" } }));
          return;
        }
        const config = await removeConfiguredAccount(provider as MultiAccountProviderId, id);
        cachedEnvelope = null;
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ success: true, accounts: config.accounts ?? [] }));
        return;
      }
      res.writeHead(405, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: { code: "METHOD_NOT_ALLOWED" } }));
      return;
    }

    if (pathname === "/api/accounts/antigravity/save" && req.method === "POST") {
      try {
        const body = await readApiBody(req, res);
        if (body === null) return;
        const parsed = JSON.parse(body || "{}") as Record<string, unknown>;
        const accountId = sanitizeAccountId(String(parsed.id || parsed.label || "default"));
        if (!accountId) {
          res.writeHead(400, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ error: { code: "INVALID_ACCOUNT" } }));
          return;
        }
        const label =
          typeof parsed.label === "string" && parsed.label.trim()
            ? parsed.label.trim()
            : accountId;
        const snap = await Effect.runPromise(readAntigravity({ accountId, accountLabel: label }));
        await upsertConfiguredAccount({
          provider: "antigravity",
          id: accountId,
          label,
          monthlyPriceUsd:
            typeof parsed.monthlyPriceUsd === "number" ? parsed.monthlyPriceUsd : undefined,
        });
        const updated = await writeConfig({
          activeAntigravityAccountId: accountId,
          antigravityCachedSnapshots: { [accountId]: snap },
        });
        cachedEnvelope = null;
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ success: true, snapshot: snap, config: updated }));
      } catch {
        res.writeHead(500, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ error: { code: "ANTIGRAVITY_SAVE_FAILED" } }));
      }
      return;
    }

    if (pathname === "/api/status") {
      try {
        const forceFresh = url.searchParams.get("fresh") === "1";
        const now = Date.now();
        if (!forceFresh && cachedEnvelope && now < cachedEnvelope.expiresAt) {
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(cachedEnvelope.data);
          return;
        }

        const ids = PROVIDER_METADATA.map((item) => item.id);
        const snapshots = await Effect.runPromise(readSnapshots(ids));
        const creditFailed = await recordCreditSnapshots(snapshots).then(() => false, () => true);
        const envelope = {
          schemaVersion: 1,
          generatedAt: new Date().toISOString(),
          providers: snapshots,
          errors: creditFailed ? [{ code: "CREDIT_HISTORY_WRITE_FAILED" }] : [],
        };
        const serialized = JSON.stringify(envelope);
        cachedEnvelope = { data: serialized, expiresAt: now + 15_000 };
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(serialized);
      } catch (err) {
        res.writeHead(500, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ error: String(err) }));
      }
      return;
    }

    if (pathname === "/api/aggregate") {
      try {
        const forceFresh = url.searchParams.get("fresh") === "1";
        const nowMs = Date.now();
        let providersList: readonly any[];
        if (!forceFresh && cachedEnvelope && nowMs < cachedEnvelope.expiresAt) {
          providersList = (JSON.parse(cachedEnvelope.data) as { providers: any[] }).providers;
        } else {
          const ids = PROVIDER_METADATA.map((item) => item.id);
          providersList = await Effect.runPromise(readSnapshots(ids));
          const envelope = {
            schemaVersion: 1,
            generatedAt: new Date().toISOString(),
            providers: providersList,
            errors: [],
          };
          cachedEnvelope = { data: JSON.stringify(envelope), expiresAt: nowMs + 15_000 };
        }
        const cfg = readConfigSync();
        const rawHorizon = url.searchParams.get("horizon");
        const rawWeight = url.searchParams.get("weight");
        const accountOverrides = (cfg.accounts ?? []).map((acc) => ({
          providerId: acc.provider,
          accountId: acc.id,
          ...(acc.monthlyPriceUsd !== undefined ? { monthlyPriceUsd: acc.monthlyPriceUsd } : {}),
          ...(acc.billingDay !== undefined ? { billingDay: acc.billingDay } : {}),
          ...(acc.included !== undefined ? { included: acc.included } : {}),
        }));
        const basePortfolio =
          cfg.portfolio ?? createDefaultPortfolio(providersList, { overrides: accountOverrides });
        const portfolio = {
          ...basePortfolio,
          horizon:
            rawHorizon === "budget" || rawHorizon === "session"
              ? (rawHorizon as QuotaHorizon)
              : basePortfolio.horizon,
          weightMode:
            rawWeight === "price" || rawWeight === "equal" || rawWeight === "custom"
              ? (rawWeight as WeightMode)
              : basePortfolio.weightMode,
        };
        const aggregate = aggregateQuota(providersList, portfolio, new Date(nowMs));
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            schemaVersion: 1,
            generatedAt: new Date(nowMs).toISOString(),
            portfolio,
            aggregate,
            providers: providersList,
          }),
        );
      } catch (err) {
        res.writeHead(500, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ error: String(err) }));
      }
      return;
    }

    if (pathname === "/api/credits") {
      if (req.method !== "GET") { res.writeHead(405, { Allow: "GET, OPTIONS", "Cache-Control": "no-store" }).end(); return; }
      try { const result = await readCredits(undefined, url.searchParams.get("since") ?? "30d"); res.writeHead(200, { "Content-Type": "application/json", "Cache-Control": "no-store" }); res.end(JSON.stringify(result)); }
      catch { res.writeHead(400, { "Content-Type": "application/json" }); res.end(JSON.stringify({ error: "INVALID_RANGE" })); }
      return;
    }

    if (pathname === "/api/history") {
      try {
        const from = url.searchParams.get("from") || undefined;
        const to = url.searchParams.get("to") || undefined;
        const provider = url.searchParams.get("provider") || undefined;
        const windowId = url.searchParams.get("window") || undefined;

        const result = await queryHistory({ from, to, provider, windowId });
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            schemaVersion: 1,
            generatedAt: new Date().toISOString(),
            events: result.events,
            invalidLines: result.invalidLines,
          }),
        );
      } catch (err) {
        res.writeHead(500, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ error: String(err) }));
      }
      return;
    }

    if (pathname === "/api/forecast") {
      try {
        const provider = url.searchParams.get("provider") || undefined;
        const windowId = url.searchParams.get("window") || undefined;
        const mode = (url.searchParams.get("mode") || "all-window") as any;

        const result = await queryForecasts({ provider, windowId, mode });
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            schemaVersion: 1,
            generatedAt: new Date().toISOString(),
            forecasts: result.forecasts,
            invalidLines: result.invalidLines,
          }),
        );
      } catch (err) {
        res.writeHead(500, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ error: String(err) }));
      }
      return;
    }

    if (pathname === "/api/codex/reset-limit") {
      if (req.method !== "POST") {
        res.writeHead(405, { "Content-Type": "application/json", Allow: "POST, OPTIONS" });
        res.end(JSON.stringify({ error: { code: "METHOD_NOT_ALLOWED" } }));
        return;
      }
      try {
        const body = await readApiBody(req, res);
        if (body === null) return;
        let parsed: Record<string, unknown> = {};
        if (body.trim()) {
          try {
            const raw = JSON.parse(body);
            if (raw && typeof raw === "object" && !Array.isArray(raw)) {
              parsed = raw as Record<string, unknown>;
            }
          } catch {
            res.writeHead(400, { "Content-Type": "application/json" });
            res.end(JSON.stringify({ error: { code: "INVALID_REQUEST" } }));
            return;
          }
        }
        const accountId = typeof parsed.accountId === "string" ? parsed.accountId.trim() : "";
        const creditId = typeof parsed.creditId === "string" ? parsed.creditId.trim() : null;
        const idempotencyKey =
          typeof parsed.idempotencyKey === "string" && parsed.idempotencyKey.trim()
            ? parsed.idempotencyKey.trim()
            : undefined;
        let codexHome =
          typeof parsed.codexHome === "string" && parsed.codexHome.trim()
            ? parsed.codexHome.trim()
            : undefined;
        if (!codexHome && accountId && accountId !== "default") {
          const cfg = readConfigSync();
          const acc = (cfg.accounts ?? []).find(
            (a) => a.provider === "codex" && a.id === accountId,
          );
          codexHome = acc?.dir ?? defaultAccountDir("codex", accountId);
        }
        const result = await consumeCodexRateLimitResetCredit({
          codexHome,
          creditId,
          idempotencyKey,
        });
        cachedEnvelope = null;
        res.writeHead(200, { "Content-Type": "application/json", "Cache-Control": "no-store" });
        res.end(
          JSON.stringify({
            schemaVersion: 1,
            generatedAt: new Date().toISOString(),
            ...result,
          }),
        );
      } catch (error) {
        const code = error instanceof CodexTransportError ? error.code : "CODEX_RESET_FAILED";
        res.writeHead(500, { "Content-Type": "application/json", "Cache-Control": "no-store" });
        res.end(
          JSON.stringify({
            schemaVersion: 1,
            generatedAt: new Date().toISOString(),
            error: { code },
          }),
        );
      }
      return;
    }

    if (pathname === "/api/collect" && req.method === "POST") {
      try {
        const result = await collectSnapshots({ providers });
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            schemaVersion: 1,
            generatedAt: new Date().toISOString(),
            ...result,
          }),
        );
      } catch (err) {
        res.writeHead(500, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ error: String(err) }));
      }
      return;
    }

    // Static Web UI Hosting
    if (webDir) {
      let relativePath = pathname === "/" ? "/index.html" : pathname;
      let filePath = join(webDir, relativePath);

      try {
        let fileStat = await stat(filePath).catch(() => null);
        // SPA Fallback: if not found or is directory, serve index.html
        if (!fileStat || fileStat.isDirectory()) {
          filePath = join(webDir, "index.html");
          fileStat = await stat(filePath).catch(() => null);
        }

        if (fileStat && fileStat.isFile()) {
          const ext = extname(filePath).toLowerCase();
          const contentType = MIME_TYPES[ext] ?? "application/octet-stream";
          const data = await readFile(filePath);
          res.writeHead(200, { "Content-Type": contentType });
          res.end(data);
          return;
        }
      } catch {
        // Fallback to error below
      }
    }

    // Fallback landing page if web bundle not built
    res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
    res.end(`
      <!DOCTYPE html>
      <html>
        <head>
          <title>Kuota Web Workbench</title>
          <style>
            body { font-family: -apple-system, BlinkMacSystemFont, sans-serif; background: #09090b; color: #f4f4f5; display: flex; align-items: center; justify-content: center; height: 100vh; margin: 0; }
            .card { background: #18181b; border: 1px solid #27272a; border-radius: 12px; padding: 32px; max-width: 480px; text-align: center; }
            h1 { font-size: 20px; margin-bottom: 8px; color: #fff; }
            p { font-size: 14px; color: #a1a1aa; line-height: 1.5; }
            code { background: #27272a; padding: 2px 6px; border-radius: 4px; font-size: 12px; color: #38bdf8; }
          </style>
        </head>
        <body>
          <div class="card">
            <h1>Kuota Web Workbench</h1>
            <p>Static bundle was not detected beside the CLI binary.</p>
            <p>API endpoint is active at <code>/api/status</code>.</p>
          </div>
        </body>
      </html>
    `);
  });

  return server;
}

export async function startWebServer(
  options: WebServerOptions = {},
  output: CliOutput = {
    writeStdout: (m) => process.stdout.write(`${m}\n`),
    writeStderr: (m) => process.stderr.write(`${m}\n`),
  },
  providers: readonly QuotaProvider[] = builtInProviders(),
  agentUsageService?: AgentUsageService,
): Promise<void> {
  const port = options.port ?? 5173;
  const host = options.host ?? "127.0.0.1";
  const shouldOpen = options.open ?? true;
  const server = await createWebServer(output, providers, agentUsageService, options.durability);

  return new Promise((resolve) => {
    server.listen(port, host, () => {
      const serverUrl = `http://${host}:${port}`;
      output.writeStdout(`\n  ⚡ Kuota Web Workbench running at: ${serverUrl}`);
      output.writeStdout(`  Press Ctrl+C to stop.\n`);

      if (shouldOpen) {
        openBrowser(serverUrl);
      }

      // The explicit report server relies on the scheduled quota collector.
      if (options.durability) return;

      // Initial background snapshot collection (delayed 3s after startup)
      setTimeout(() => {
        void collectSnapshots({ providers }).catch(() => {});
      }, 3000);

      // Periodic 15-minute background snapshot collection
      const collectInterval = setInterval(
        () => {
          void collectSnapshots({ providers }).catch(() => {});
        },
        15 * 60 * 1000,
      );

      const clearCollectTimer = () => clearInterval(collectInterval);
      process.on("SIGINT", clearCollectTimer);
      process.on("SIGTERM", clearCollectTimer);
    });

    const shutdown = () => {
      server.close(() => {
        resolve();
      });
    };

    process.on("SIGINT", shutdown);
    process.on("SIGTERM", shutdown);
  });
}
