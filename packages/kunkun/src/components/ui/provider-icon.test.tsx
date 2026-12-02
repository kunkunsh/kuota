import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { ProviderIcon } from "./provider-icon.js";

describe("ProviderIcon", () => {
  it("renders bundled GitHub Copilot icon instead of generic CPU chip fallback", () => {
    for (const provider of ["copilot", "githubcopilot", "github-copilot"]) {
      const html = renderToStaticMarkup(<ProviderIcon provider={provider} size={16} />);
      expect(html).toContain("<svg");
      // Generic CPU chip uses <rect width="16" height="16" x="4" y="4" rx="2"/>
      expect(html).not.toContain('rx="2"');
      expect(html).toContain("M23.922 16.997");
    }
  });

  it("uses light-mode and dark-mode contrast classes for grok/xai and monochrome-friendly icons", () => {
    const grokHtml = renderToStaticMarkup(<ProviderIcon provider="grok" />);
    expect(grokHtml).toContain("text-zinc-900 dark:text-zinc-100");
    expect(grokHtml).toContain("<svg");

    const xaiHtml = renderToStaticMarkup(<ProviderIcon provider="xai" />);
    expect(xaiHtml).toContain("text-zinc-900 dark:text-zinc-100");
    expect(xaiHtml).toContain("<svg");
  });

  it("renders bundled icons synchronously for all known providers including anthropic-api and opencode", () => {
    for (const provider of ["anthropic-api", "opencode", "opencodego", "claude", "codex"]) {
      const html = renderToStaticMarkup(<ProviderIcon provider={provider} />);
      expect(html).toContain("<svg");
      expect(html).not.toContain('rx="2"');
    }
  });

  it("falls back to generic AI chip SVG for unknown providers", () => {
    const html = renderToStaticMarkup(<ProviderIcon provider="unknown-custom" />);
    expect(html).toContain("<svg");
    expect(html).toContain('rx="2"');
  });
});
