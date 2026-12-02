import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { DurabilityView } from "../components/views/durability-view.js";
import { isTauri } from "./tauri.js";

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("Tauri runtime detection", () => {
  it("detects __TAURI_INTERNALS__ and __TAURI__ globals", () => {
    expect(isTauri()).toBe(false);

    vi.stubGlobal("window", { __TAURI_INTERNALS__: {} });
    expect(isTauri()).toBe(true);

    vi.stubGlobal("window", { __TAURI__: {} });
    expect(isTauri()).toBe(true);
  });

  it("allows DurabilityView in Tauri desktop instead of blocking with web-only notice", () => {
    vi.stubGlobal("window", {
      __TAURI_INTERNALS__: {},
      location: { protocol: "tauri:", hostname: "localhost" },
    });
    const html = renderToStaticMarkup(<DurabilityView />);
    expect(html).not.toContain("kuota web --durability");
  });

  it("keeps fallback notice for non-local web origins outside Tauri", () => {
    vi.stubGlobal("window", {
      location: { protocol: "https:", hostname: "example.com" },
    });
    const html = renderToStaticMarkup(<DurabilityView />);
    expect(html).toContain("kuota web --durability");
  });
});
