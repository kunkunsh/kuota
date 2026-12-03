import * as React from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { I18nProvider, useI18n } from "./i18n.js";
import {
  extractLocaleFromEventPayload,
  readInitialHostLocale,
  resetLastHostLocale,
  subscribeKunkunLocaleChanges,
} from "./kunkun-locale.js";

/**
 * Stand-in for the Kunkun SDK frame bridge (`@kunkunsh/api/frame`). The real module is
 * only present when kuota is embedded in kunkun-v2.1; standalone builds alias it to a stub.
 */
const frameBridge = vi.hoisted(() => {
  const listeners = new Set<(payload: unknown) => void>();
  const events = {
    on: vi.fn((event: string, listener: (payload: unknown) => void) => {
      if (event === "locale.changed") listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    }),
    off: vi.fn(),
  };
  return { listeners, events, connectHost: vi.fn(async () => ({})) };
});

vi.mock("@kunkunsh/api/frame", () => ({
  connectHost: frameBridge.connectHost,
  events: frameBridge.events,
}));

/**
 * Minimal DOM + Window harness for mounting React 19 (`createRoot` + `act`)
 * in Vitest's Node environment without pulling in jsdom/happy-dom.
 */
class MiniNode {
  nodeType: number;
  nodeName: string;
  tagName: string;
  ownerDocument: MiniDocument | null;
  parentNode: MiniNode | null = null;
  childNodes: MiniNode[] = [];
  attributes: Record<string, string> = {};
  nodeValue: string | null = null;
  style: Record<string, string> = {};
  lang = "";

  constructor(nodeType: number, nodeName: string, ownerDocument: MiniDocument | null) {
    this.nodeType = nodeType;
    this.nodeName = nodeName;
    this.tagName = nodeName;
    this.ownerDocument = ownerDocument;
  }

  get firstChild(): MiniNode | null {
    return this.childNodes[0] ?? null;
  }

  get nextSibling(): MiniNode | null {
    if (!this.parentNode) return null;
    const idx = this.parentNode.childNodes.indexOf(this);
    return idx >= 0 && idx + 1 < this.parentNode.childNodes.length
      ? this.parentNode.childNodes[idx + 1]!
      : null;
  }

  get textContent(): string {
    if (this.nodeType === 3) return this.nodeValue ?? "";
    return this.childNodes.map((child) => child.textContent).join("");
  }

  set textContent(value: string) {
    if (this.nodeType === 3) {
      this.nodeValue = value;
      return;
    }
    this.childNodes = [];
    if (value) {
      const text = new MiniNode(3, "#text", this.ownerDocument);
      text.nodeValue = value;
      this.appendChild(text);
    }
  }

  appendChild(child: MiniNode): MiniNode {
    if (child.parentNode) {
      child.parentNode.removeChild(child);
    }
    child.parentNode = this;
    this.childNodes.push(child);
    return child;
  }

  insertBefore(newChild: MiniNode, refChild: MiniNode | null): MiniNode {
    if (!refChild) return this.appendChild(newChild);
    if (newChild.parentNode) {
      newChild.parentNode.removeChild(newChild);
    }
    const idx = this.childNodes.indexOf(refChild);
    if (idx === -1) return this.appendChild(newChild);
    newChild.parentNode = this;
    this.childNodes.splice(idx, 0, newChild);
    return newChild;
  }

  removeChild(child: MiniNode): MiniNode {
    const idx = this.childNodes.indexOf(child);
    if (idx >= 0) {
      this.childNodes.splice(idx, 1);
      child.parentNode = null;
    }
    return child;
  }

  setAttribute(name: string, value: string): void {
    this.attributes[name] = String(value);
  }

  removeAttribute(name: string): void {
    delete this.attributes[name];
  }

  addEventListener(): void {}
  removeEventListener(): void {}
}

class MiniDocument extends MiniNode {
  documentElement: MiniNode;
  body: MiniNode;
  activeElement: MiniNode | null = null;
  defaultView: unknown = null;

  constructor() {
    super(9, "#document", null);
    this.ownerDocument = this;
    this.documentElement = new MiniNode(1, "HTML", this);
    this.body = new MiniNode(1, "BODY", this);
    this.appendChild(this.documentElement);
    this.documentElement.appendChild(this.body);
  }

  createElement(tag: string): MiniNode {
    return new MiniNode(1, tag.toUpperCase(), this);
  }

  createElementNS(_ns: string, tag: string): MiniNode {
    return this.createElement(tag);
  }

  createTextNode(text: string): MiniNode {
    const node = new MiniNode(3, "#text", this);
    node.nodeValue = text;
    return node;
  }

  createComment(text: string): MiniNode {
    const node = new MiniNode(8, "#comment", this);
    node.nodeValue = text;
    return node;
  }
}

interface TestEnv {
  windowTarget: EventTarget & Record<string, unknown>;
  document: MiniDocument;
  storageMap: Map<string, string>;
  container: MiniNode;
  mount: (element: React.ReactElement) => Promise<void>;
  unmount: () => Promise<void>;
}

function setupBrowserEnv(options?: {
  search?: string;
  navigatorLanguage?: string;
  initialStorageLang?: string;
  hostLocaleGlobal?: string;
  hostEvents?: unknown;
  kunkunEvents?: unknown;
}): TestEnv {
  const document = new MiniDocument();
  const storageMap = new Map<string, string>();
  if (options?.initialStorageLang) {
    storageMap.set("kuota-language", options.initialStorageLang);
  }

  const localStorageMock = {
    getItem: (key: string) => storageMap.get(key) ?? null,
    setItem: (key: string, val: string) => {
      storageMap.set(key, String(val));
    },
    removeItem: (key: string) => {
      storageMap.delete(key);
    },
    clear: () => {
      storageMap.clear();
    },
  };

  const windowTarget = new EventTarget() as EventTarget & Record<string, unknown>;
  windowTarget.location = { search: options?.search ?? "" };
  windowTarget.document = document;
  windowTarget.localStorage = localStorageMock;
  windowTarget.parent = windowTarget;
  windowTarget.HTMLIFrameElement = class HTMLIFrameElement {};
  document.defaultView = windowTarget;

  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("window", windowTarget);
  vi.stubGlobal("document", document);
  vi.stubGlobal("localStorage", localStorageMock);
  vi.stubGlobal("navigator", { language: options?.navigatorLanguage ?? "en-US" });

  if (options?.hostLocaleGlobal !== undefined) {
    vi.stubGlobal("__KUNKUN_LOCALE__", options.hostLocaleGlobal);
  }
  if (options?.hostEvents !== undefined) {
    vi.stubGlobal("__KUNKUN_HOST_EVENTS__", options.hostEvents);
  }
  if (options?.kunkunEvents !== undefined) {
    vi.stubGlobal("kunkun", { events: options.kunkunEvents });
  }

  const container = document.createElement("div");
  document.body.appendChild(container);
  let root: Root | null = null;

  return {
    windowTarget,
    document,
    storageMap,
    container,
    async mount(element: React.ReactElement) {
      await React.act(async () => {
        root = createRoot(container as unknown as Element);
        root.render(element);
      });
    },
    async unmount() {
      if (!root) return;
      await React.act(async () => {
        root?.unmount();
      });
      root = null;
    },
  };
}

function I18nProbe() {
  const { lang, t } = useI18n();
  return (
    <div data-lang={lang}>
      {lang}:{t("nav.settings")}
    </div>
  );
}

beforeEach(() => {
  resetLastHostLocale();
  delete (globalThis as Record<string, unknown>).__KUNKUN_LOCALE__;
  delete (globalThis as Record<string, unknown>).__KUNKUN_HOST_EVENTS__;
  delete (globalThis as Record<string, unknown>).kunkun;
});

afterEach(() => {
  vi.unstubAllGlobals();
  delete (globalThis as Record<string, unknown>).__KUNKUN_LOCALE__;
  delete (globalThis as Record<string, unknown>).__KUNKUN_HOST_EVENTS__;
  delete (globalThis as Record<string, unknown>).kunkun;
});

describe("extractLocaleFromEventPayload", () => {
  it("extracts and normalizes direct { locale } payloads", () => {
    expect(extractLocaleFromEventPayload({ locale: "en" })).toBe("en");
    expect(extractLocaleFromEventPayload({ locale: "en-US" })).toBe("en");
    expect(extractLocaleFromEventPayload({ locale: "zh-CN" })).toBe("zh");
    expect(extractLocaleFromEventPayload({ locale: "zh-HK" })).toBe("zh");
    expect(extractLocaleFromEventPayload({ locale: "zh-Hans" })).toBe("zh");
  });

  it("extracts KunkunEventDelivery { name: 'locale.changed', payload: { locale } }", () => {
    expect(
      extractLocaleFromEventPayload({
        name: "locale.changed",
        payload: { locale: "zh-CN" },
      }),
    ).toBe("zh");

    expect(
      extractLocaleFromEventPayload({
        name: "theme.changed",
        payload: { locale: "zh-CN" },
      }),
    ).toBeNull();
  });

  it("extracts typed { type: 'locale.changed' } payloads", () => {
    expect(
      extractLocaleFromEventPayload({
        type: "locale.changed",
        locale: "zh-HK",
      }),
    ).toBe("zh");

    expect(
      extractLocaleFromEventPayload({
        type: "locale.changed",
        payload: { locale: "en-GB" },
      }),
    ).toBe("en");

    expect(
      extractLocaleFromEventPayload({
        type: "kunkun:locale.changed",
        payload: { locale: "zh-Hans" },
      }),
    ).toBe("zh");

    expect(
      extractLocaleFromEventPayload({
        type: "other.event",
        locale: "zh-CN",
      }),
    ).toBeNull();
  });

  it("extracts kkrpc onKunkunEvent envelopes", () => {
    expect(
      extractLocaleFromEventPayload({
        method: "onKunkunEvent",
        args: [{ name: "locale.changed", payload: { locale: "zh-CN" } }],
      }),
    ).toBe("zh");

    expect(
      extractLocaleFromEventPayload({
        args: [{ name: "locale.changed", payload: { locale: "en-US" } }],
      }),
    ).toBe("en");

    expect(
      extractLocaleFromEventPayload({
        args: ["locale.changed", { locale: "zh-Hans" }],
      }),
    ).toBe("zh");

    expect(
      extractLocaleFromEventPayload({
        method: "unrelatedMethod",
        args: [{ name: "locale.changed", payload: { locale: "zh-CN" } }],
      }),
    ).toBeNull();
  });

  it("extracts JSON-serialized event payloads and rejects unsupported locales or invalid shapes", () => {
    expect(
      extractLocaleFromEventPayload(
        JSON.stringify({ name: "locale.changed", payload: { locale: "zh-CN" } }),
      ),
    ).toBe("zh");

    expect(extractLocaleFromEventPayload({ locale: "fr-FR" })).toBeNull();
    expect(extractLocaleFromEventPayload({ name: "locale.changed", payload: { locale: "ja" } })).toBeNull();
    expect(extractLocaleFromEventPayload(null)).toBeNull();
    expect(extractLocaleFromEventPayload(undefined)).toBeNull();
    expect(extractLocaleFromEventPayload(42)).toBeNull();
    expect(extractLocaleFromEventPayload("zh-CN")).toBeNull();
    expect(extractLocaleFromEventPayload({})).toBeNull();
  });
});

describe("readInitialHostLocale", () => {
  it("reads ?locale= and ?lang= from window.location.search and falls back to __KUNKUN_LOCALE__", () => {
    vi.stubGlobal("window", { location: { search: "?foo=bar&locale=zh-CN" } });
    expect(readInitialHostLocale()).toBe("zh");

    vi.stubGlobal("window", { location: { search: "?lang=zh-HK" } });
    expect(readInitialHostLocale()).toBe("zh");

    vi.stubGlobal("window", { location: { search: "" } });
    vi.stubGlobal("__KUNKUN_LOCALE__", "zh-Hans");
    expect(readInitialHostLocale()).toBe("zh");

    // Query param takes priority over host global
    vi.stubGlobal("window", { location: { search: "?locale=en-US" } });
    expect(readInitialHostLocale()).toBe("en");
  });

  it("returns null when no supported host locale is provided", () => {
    vi.stubGlobal("window", { location: { search: "?locale=fr" } });
    expect(readInitialHostLocale()).toBeNull();
  });
});

describe("I18nProvider host locale integration", () => {
  it("prioritizes readInitialHostLocale() over localStorage and navigator.language", async () => {
    const env = setupBrowserEnv({
      search: "?locale=zh-CN",
      initialStorageLang: "en",
      navigatorLanguage: "en-US",
    });

    await env.mount(
      <I18nProvider>
        <I18nProbe />
      </I18nProvider>,
    );

    expect(env.container.textContent).toBe("zh:系统设置");
    expect(env.document.documentElement.lang).toBe("zh");

    await env.unmount();
  });

  it("switches language dynamically on window MessageEvent (KunkunEventDelivery & kkrpc)", async () => {
    const env = setupBrowserEnv({ navigatorLanguage: "en-US" });

    await env.mount(
      <I18nProvider>
        <I18nProbe />
      </I18nProvider>,
    );
    expect(env.container.textContent).toBe("en:Settings");

    await React.act(async () => {
      env.windowTarget.dispatchEvent(
        new MessageEvent("message", {
          data: { name: "locale.changed", payload: { locale: "zh-CN" } },
        }),
      );
    });
    expect(env.container.textContent).toBe("zh:系统设置");
    expect(env.document.documentElement.lang).toBe("zh");
    expect(env.storageMap.get("kuota-language")).toBe("zh");

    await React.act(async () => {
      env.windowTarget.dispatchEvent(
        new MessageEvent("message", {
          data: {
            method: "onKunkunEvent",
            args: [{ name: "locale.changed", payload: { locale: "en-US" } }],
          },
        }),
      );
    });
    expect(env.container.textContent).toBe("en:Settings");
    expect(env.document.documentElement.lang).toBe("en");

    await env.unmount();
  });

  it("switches language dynamically on CustomEvent('kunkun:locale.changed') and CustomEvent('locale.changed')", async () => {
    const env = setupBrowserEnv({ navigatorLanguage: "en-US" });

    await env.mount(
      <I18nProvider>
        <I18nProbe />
      </I18nProvider>,
    );
    expect(env.container.textContent).toBe("en:Settings");

    await React.act(async () => {
      env.windowTarget.dispatchEvent(
        new CustomEvent("kunkun:locale.changed", {
          detail: { locale: "zh-HK" },
        }),
      );
    });
    expect(env.container.textContent).toBe("zh:系统设置");

    await React.act(async () => {
      env.windowTarget.dispatchEvent(
        new CustomEvent("locale.changed", {
          detail: { payload: { locale: "en" } },
        }),
      );
    });
    expect(env.container.textContent).toBe("en:Settings");

    await env.unmount();
  });

  it("switches language via __KUNKUN_HOST_EVENTS__.on('locale.changed', ...) and unsubscribes on unmount", async () => {
    const listeners = new Set<(payload: unknown) => void>();
    const unsubSpy = vi.fn();
    const hostEvents = {
      on: vi.fn((event: string, cb: (payload: unknown) => void) => {
        if (event === "locale.changed") {
          listeners.add(cb);
        }
        return () => {
          listeners.delete(cb);
          unsubSpy();
        };
      }),
    };

    const env = setupBrowserEnv({
      navigatorLanguage: "en-US",
      hostEvents,
    });

    await env.mount(
      <I18nProvider>
        <I18nProbe />
      </I18nProvider>,
    );
    expect(hostEvents.on).toHaveBeenCalledWith("locale.changed", expect.any(Function));
    expect(env.container.textContent).toBe("en:Settings");

    await React.act(async () => {
      for (const cb of listeners) {
        cb({ locale: "zh-Hans" });
      }
    });
    expect(env.container.textContent).toBe("zh:系统设置");
    expect(env.document.documentElement.lang).toBe("zh");

    await env.unmount();
    expect(unsubSpy).toHaveBeenCalledTimes(1);
    expect(listeners.size).toBe(0);
  });

  it("does not emit a locale on embedding until the host sends one", async () => {
    const windowTarget = new EventTarget() as EventTarget & Record<string, unknown>;
    windowTarget.parent = {}; // Simulate window.parent !== window
    vi.stubGlobal("window", windowTarget);

    const onLocale = vi.fn();
    const unsubscribe = subscribeKunkunLocaleChanges(onLocale);

    // Allow microtasks from the frame bridge import to settle without throwing
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(onLocale).not.toHaveBeenCalled();

    unsubscribe();
  });
});

describe("subscribeKunkunLocaleChanges embedded Kunkun frame bridge", () => {
  function embedInIframe(): EventTarget & Record<string, unknown> {
    const windowTarget = new EventTarget() as EventTarget & Record<string, unknown>;
    windowTarget.parent = {}; // Simulate window.parent !== window
    vi.stubGlobal("window", windowTarget);
    return windowTarget;
  }

  beforeEach(() => {
    frameBridge.listeners.clear();
    vi.clearAllMocks();
  });

  it("calls connectHost without theme takeover and follows locale.changed from the host bus", async () => {
    embedInIframe();

    const onLocale = vi.fn();
    const unsubscribe = subscribeKunkunLocaleChanges(onLocale);

    await vi.waitFor(() => expect(frameBridge.listeners.size).toBe(1));
    expect(frameBridge.connectHost).toHaveBeenCalledWith({ applyTheme: false });
    expect(frameBridge.events.on).toHaveBeenCalledWith("locale.changed", expect.any(Function));

    for (const listener of frameBridge.listeners) {
      listener({ name: "locale.changed", payload: { locale: "zh-CN" } });
    }
    expect(onLocale).toHaveBeenCalledWith("zh");

    unsubscribe();
    expect(frameBridge.listeners.size).toBe(0);
  });

  it("keeps following locale.changed when the stub bridge exports no connectHost", async () => {
    vi.resetModules();
    vi.doMock("@kunkunsh/api/frame", () => ({
      connectHost: undefined,
      events: frameBridge.events,
    }));
    try {
      const locale = await import("./kunkun-locale.js");
      embedInIframe();

      const onLocale = vi.fn();
      const unsubscribe = locale.subscribeKunkunLocaleChanges(onLocale);

      await vi.waitFor(() => expect(frameBridge.listeners.size).toBe(1));
      expect(frameBridge.connectHost).not.toHaveBeenCalled();

      for (const listener of frameBridge.listeners) {
        listener({ locale: "en-US" });
      }
      expect(onLocale).toHaveBeenCalledWith("en");

      unsubscribe();
    } finally {
      vi.doMock("@kunkunsh/api/frame", () => ({
        connectHost: frameBridge.connectHost,
        events: frameBridge.events,
      }));
      vi.resetModules();
    }
  });
});

describe("providers mounted around a host locale.changed", () => {
  /** Browser storage that throws, as in a sandboxed host iframe. */
  function blockStorage(): void {
    const denied = (): never => {
      throw new Error("storage blocked");
    };
    vi.stubGlobal("localStorage", {
      getItem: denied,
      setItem: denied,
      removeItem: denied,
      clear: denied,
    });
  }

  it("a provider mounted after the host sent zh starts in zh, without a manual toggle", async () => {
    const env = setupBrowserEnv({ navigatorLanguage: "en-US" });
    blockStorage();

    await env.mount(
      <I18nProvider>
        <I18nProbe />
      </I18nProvider>,
    );
    await React.act(async () => {
      env.windowTarget.dispatchEvent(
        new MessageEvent("message", {
          data: { name: "locale.changed", payload: { locale: "zh" } },
        }),
      );
    });
    expect(env.container.textContent).toBe("zh:系统设置");
    await env.unmount();

    await env.mount(
      <I18nProvider>
        <I18nProbe />
      </I18nProvider>,
    );
    expect(env.container.textContent).toBe("zh:系统设置");

    await env.unmount();
  });

  it("a nested provider mounted after the host sent zh shares the outer store", async () => {
    const env = setupBrowserEnv({ navigatorLanguage: "en-US" });
    blockStorage();
    let showInner: (value: boolean) => void = () => undefined;

    function Shell() {
      const [inner, setInner] = React.useState(false);
      showInner = setInner;
      return (
        <I18nProvider>
          {inner ? (
            <I18nProvider>
              <I18nProbe />
            </I18nProvider>
          ) : (
            <I18nProbe />
          )}
        </I18nProvider>
      );
    }

    await env.mount(<Shell />);
    await React.act(async () => {
      env.windowTarget.dispatchEvent(
        new MessageEvent("message", {
          data: { name: "locale.changed", payload: { locale: "zh" } },
        }),
      );
    });
    expect(env.container.textContent).toBe("zh:系统设置");

    await React.act(async () => {
      showInner(true);
    });
    expect(env.container.textContent).toBe("zh:系统设置");

    await env.unmount();
  });
});
