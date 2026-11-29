import { describe, expect, it } from "vitest";
import { translations, normalizeLanguage } from "./i18n.js";

describe("i18n translations", () => {
  it("provides comprehensive translations for English and Chinese", () => {
    expect(translations.en).toBeDefined();
    expect(translations.zh).toBeDefined();
    expect(Object.keys(translations.en).length).toBeGreaterThan(40);
    expect(Object.keys(translations.zh).length).toBeGreaterThan(40);
  });

  it("has matching keys in both language dictionaries", () => {
    const enKeys = Object.keys(translations.en).sort();
    const zhKeys = Object.keys(translations.zh).sort();

    expect(zhKeys).toEqual(enKeys);
    for (const key of enKeys) {
      expect(translations.zh[key]).toBeDefined();
      expect(typeof translations.zh[key]).toBe("string");
      expect(translations.zh[key].length).toBeGreaterThan(0);
    }
  });

  it("contains required update check and pacing strings in Chinese", () => {
    expect(translations.zh["update.check"]).toBe("检查更新");
    expect(translations.zh["update.up_to_date"]).toBe("已是最新版本");
    expect(translations.zh["pacing.overspent"]).toBe("消耗过快");
    expect(translations.zh["pacing.on_pace"]).toBe("节奏良好");
  });
});

describe("locale normalization", () => {
  it.each([ ["zh-CN", "zh"], ["zh-Hans", "zh"], ["zh-TW", "zh"], ["zh-Hant", "zh"], ["en-US", "en"], ["fr", null] ])("normalizes %s", (input, expected) => {
    expect(normalizeLanguage(input)).toBe(expected);
  });
});
