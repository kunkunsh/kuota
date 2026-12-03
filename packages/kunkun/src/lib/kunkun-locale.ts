import { isTauri } from "./tauri.js";

export type Language = "en" | "zh";

export function normalizeLanguage(locale: string | null | undefined): Language | null {
  if (typeof locale !== "string") return null;
  const primary = locale.trim().toLowerCase().split(/[-_]/)[0];
  return primary === "en" || primary === "zh" ? primary : null;
}

interface HostEventEmitter {
  on?: (event: string, listener: (payload: unknown) => void) => unknown;
  off?: (event: string, listener: (payload: unknown) => void) => void;
  removeListener?: (event: string, listener: (payload: unknown) => void) => void;
}

interface FrameModule {
  connectHost?: (options?: { applyTheme?: boolean }) => Promise<unknown>;
  events?: HostEventEmitter;
}

const LOCALE_EVENT_NAME = "locale.changed";
const CUSTOM_LOCALE_EVENT_NAME = "kunkun:locale.changed";

/** Last locale the Kunkun host delivered to this page (any path). Providers mounted later start from it. */
let lastHostLocale: Language | null = null;

/** The last locale the Kunkun host delivered to this page, or null when none arrived yet. */
export function getLastHostLocale(): Language | null {
  return lastHostLocale;
}

/** Forget the remembered host locale. Tests use it to start each case from a clean page. */
export function resetLastHostLocale(): void {
  lastHostLocale = null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function extractLocaleField(obj: Record<string, unknown>): Language | null {
  if (typeof obj.locale === "string") {
    const direct = normalizeLanguage(obj.locale);
    if (direct) return direct;
  }
  if (isRecord(obj.payload) && typeof obj.payload.locale === "string") {
    const nested = normalizeLanguage(obj.payload.locale);
    if (nested) return nested;
  }
  return null;
}

function extractFromPayload(data: unknown, depth: number): Language | null {
  if (depth > 4) return null;

  if (typeof data === "string") {
    const trimmed = data.trim();
    if (!trimmed.startsWith("{")) return null;
    try {
      return extractFromPayload(JSON.parse(trimmed), depth + 1);
    } catch {
      return null;
    }
  }

  if (!isRecord(data)) return null;

  if (typeof data.method === "string" && data.method !== "onKunkunEvent") {
    return null;
  }

  if (Array.isArray(data.args)) {
    if (data.args[0] === LOCALE_EVENT_NAME && data.args.length >= 2) {
      const argPayload = data.args[1];
      if (typeof argPayload === "string") {
        return normalizeLanguage(argPayload) ?? extractFromPayload(argPayload, depth + 1);
      }
      return extractFromPayload(argPayload, depth + 1);
    }
    for (const arg of data.args) {
      const resolved = extractFromPayload(arg, depth + 1);
      if (resolved) return resolved;
    }
    return null;
  }

  if (typeof data.name === "string") {
    return data.name === LOCALE_EVENT_NAME ? extractLocaleField(data) : null;
  }

  if (typeof data.type === "string") {
    return data.type === LOCALE_EVENT_NAME || data.type === CUSTOM_LOCALE_EVENT_NAME
      ? extractLocaleField(data)
      : null;
  }

  return extractLocaleField(data);
}

/**
 * Extract and normalize a supported Kuota language from a Kunkun host event
 * payload, postMessage envelope, or kkrpc `onKunkunEvent` frame.
 */
export function extractLocaleFromEventPayload(data: unknown): Language | null {
  return extractFromPayload(data, 0);
}

/**
 * Read an initial locale hint injected by the Kunkun host via URL query params
 * (`?locale=` / `?lang=`) or `globalThis.__KUNKUN_LOCALE__`.
 */
export function readInitialHostLocale(): Language | null {
  if (typeof window !== "undefined" && typeof window.location?.search === "string") {
    try {
      const params = new URLSearchParams(window.location.search);
      const queryLocale = normalizeLanguage(params.get("locale"));
      if (queryLocale) return queryLocale;
      const queryLang = normalizeLanguage(params.get("lang"));
      if (queryLang) return queryLang;
    } catch {
      // Ignore malformed search query
    }
  }

  const globalObj = globalThis as Record<string, unknown>;
  const winObj =
    typeof window !== "undefined" ? (window as unknown as Record<string, unknown>) : undefined;
  const rawGlobal =
    typeof globalObj.__KUNKUN_LOCALE__ === "string"
      ? globalObj.__KUNKUN_LOCALE__
      : typeof winObj?.__KUNKUN_LOCALE__ === "string"
        ? winObj.__KUNKUN_LOCALE__
        : null;

  return normalizeLanguage(rawGlobal);
}

function attachHostEmitter(
  emitter: HostEventEmitter,
  onEvent: (payload: unknown) => void,
): (() => void) | null {
  if (typeof emitter.on !== "function") return null;
  try {
    const maybeUnsub = emitter.on(LOCALE_EVENT_NAME, onEvent);
    return () => {
      if (typeof maybeUnsub === "function") {
        maybeUnsub();
      } else if (typeof emitter.off === "function") {
        emitter.off(LOCALE_EVENT_NAME, onEvent);
      } else if (typeof emitter.removeListener === "function") {
        emitter.removeListener(LOCALE_EVENT_NAME, onEvent);
      }
    };
  } catch {
    return null;
  }
}

function collectHostEmitters(): HostEventEmitter[] {
  const globalObj = globalThis as Record<string, unknown>;
  const winObj =
    typeof window !== "undefined" ? (window as unknown as Record<string, unknown>) : undefined;

  const candidates: unknown[] = [
    globalObj.__KUNKUN_HOST_EVENTS__,
    isRecord(globalObj.kunkun) ? globalObj.kunkun.events : undefined,
    winObj?.__KUNKUN_HOST_EVENTS__,
    winObj && isRecord(winObj.kunkun) ? winObj.kunkun.events : undefined,
  ];

  const emitters = new Set<HostEventEmitter>();
  for (const candidate of candidates) {
    if (isRecord(candidate) && typeof candidate.on === "function") {
      emitters.add(candidate as HostEventEmitter);
    }
  }
  return [...emitters];
}

function isEmbeddedIframe(): boolean {
  if (typeof window === "undefined") return false;
  try {
    return Boolean(window.parent && window.parent !== window);
  } catch {
    return true;
  }
}

/**
 * Subscribe to Kunkun host locale changes across postMessage, DOM CustomEvents,
 * injected host event bridges, and `@kunkunsh/api/frame` when embedded in an iframe.
 */
export function subscribeKunkunLocaleChanges(onLocale: (lang: Language) => void): () => void {
  let disposed = false;
  const cleanups: Array<() => void> = [];

  const notify = (next: Language) => {
    lastHostLocale = next;
    onLocale(next);
  };

  const emitPayload = (payload: unknown) => {
    if (disposed) return;
    const next =
      typeof payload === "string"
        ? (normalizeLanguage(payload) ?? extractLocaleFromEventPayload(payload))
        : extractLocaleFromEventPayload(payload);
    if (next) {
      notify(next);
    }
  };

  if (typeof window !== "undefined" && typeof window.addEventListener === "function") {
    const onMessage = (event: MessageEvent) => {
      if (disposed) return;
      const next = extractLocaleFromEventPayload(event.data);
      if (next) notify(next);
    };
    window.addEventListener("message", onMessage);
    cleanups.push(() => {
      window.removeEventListener?.("message", onMessage);
    });

    const onCustomLocaleEvent = (event: Event) => {
      const detail = "detail" in event ? (event as CustomEvent<unknown>).detail : undefined;
      emitPayload(detail);
    };
    window.addEventListener(CUSTOM_LOCALE_EVENT_NAME, onCustomLocaleEvent);
    window.addEventListener(LOCALE_EVENT_NAME, onCustomLocaleEvent);
    cleanups.push(() => {
      window.removeEventListener?.(CUSTOM_LOCALE_EVENT_NAME, onCustomLocaleEvent);
      window.removeEventListener?.(LOCALE_EVENT_NAME, onCustomLocaleEvent);
    });
  }

  for (const emitter of collectHostEmitters()) {
    const unsub = attachHostEmitter(emitter, emitPayload);
    if (unsub) {
      cleanups.push(unsub);
    }
  }

  if (isEmbeddedIframe() && !isTauri()) {
    void (async () => {
      try {
        // Literal specifier on purpose: vite.config.ts aliases it (SDK frame when embedded,
        // stub when standalone). A variable specifier is left as a bare import in dist/.
        const mod = (await import("@kunkunsh/api/frame")) as FrameModule;
        if (disposed || !mod) return;
        if (typeof mod.connectHost === "function") {
          await mod.connectHost({ applyTheme: false });
        }
        if (disposed || !mod.events) return;
        const unsub = attachHostEmitter(mod.events, emitPayload);
        if (unsub) {
          if (disposed) {
            unsub();
          } else {
            cleanups.push(unsub);
          }
        }
      } catch {
        // Non-fatal in standalone builds where @kunkunsh/api/frame is unavailable
      }
    })();
  }

  return () => {
    if (disposed) return;
    disposed = true;
    while (cleanups.length > 0) {
      const cleanup = cleanups.pop();
      try {
        cleanup?.();
      } catch {
        // Ignore cleanup errors
      }
    }
  };
}
