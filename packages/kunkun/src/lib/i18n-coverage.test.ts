import { readFileSync, readdirSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { describe, expect, it } from "vitest";
import { translations } from "./i18n.js";

/**
 * Localization guard for the Kuota web UI. The Chinese screens must not show English:
 * - visible JSX text and label attributes (title, aria-label, placeholder, alt) must not carry
 *   English words, except brand and unit tokens listed below;
 * - every `t("key")` must exist in the Chinese dictionary;
 * - every Chinese dictionary value must be translated (no English-only values), unless its key
 *   is a legitimately untranslated name such as the language label "English".
 */

const SRC_ROOT = fileURLToPath(new URL("..", import.meta.url));
const I18N_MODULE = fileURLToPath(new URL("./i18n.tsx", import.meta.url));

/** Brand, product and unit tokens that stay in English in every language. */
const ALLOWED_WORDS = new Set([
  "Kuota",
  "Codex",
  "Claude",
  "Antigravity",
  "OpenAI",
  "ChatGPT",
  "Anthropic",
  "Google",
  "API",
  "JSON",
  "JSONL",
  "CSV",
  "URL",
  "USD",
  "CNY",
  "macOS",
  "Windows",
  "Linux",
  "Tauri",
  "Keychain",
  "HUD",
  "ms",
  "Token",
  "Tokens",
  "English",
  "GitHub",
  "Releases",
  "Rust",
  "Raycast",
  "ROI",
  "KUOTA",
  "CLI",
]);

/** Dictionary keys whose Chinese value legitimately stays English. */
const UNTRANSLATED_KEYS = new Set(["lang.en", "lang.zh", "lang.select"]);

const ATTRIBUTE_NAMES = new Set(["title", "aria-label", "placeholder", "alt"]);

/** Object properties that render as visible labels (tabs, chips, options, empty states). */
const LABEL_PROPERTIES = new Set([
  "label",
  "title",
  "description",
  "placeholder",
  "hint",
  "tooltip",
  "subtitle",
  "caption",
  "heading",
  "emptyMessage",
  "message",
  "text",
]);

const CJK = /[\u4e00-\u9fff]/;

function sourceFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) {
      out.push(...sourceFiles(path));
    } else if (
      entry.name.endsWith(".tsx") &&
      !entry.name.includes(".test.") &&
      path !== I18N_MODULE
    ) {
      out.push(path);
    }
  }
  return out.sort();
}

/**
 * English prose words: whitespace-separated tokens that are letters (with punctuation at the edges
 * stripped). Code-like tokens (paths, identifiers with `_`, `/`, `.`, `@`) are not prose.
 */
function englishWords(text: string): string[] {
  return text
    .split(/\s+/)
    .map((token) => token.replace(/^[^A-Za-z]+|[^A-Za-z]+$/g, ""))
    .filter((token) => /^[A-Za-z][A-Za-z'-]*$/.test(token))
    .filter((token) => token.length >= 3 && !ALLOWED_WORDS.has(token));
}

/** A string literal with English prose and no Chinese text. */
function isEnglishOnlyLiteral(node: ts.Expression, childText: boolean): boolean {
  if (!ts.isStringLiteral(node) && !ts.isNoSubstitutionTemplateLiteral(node)) return false;
  const value = node.text;
  if (CJK.test(value) || englishWords(value).length === 0) return false;
  // Lowercase single words are status words when they render as visible text (a JSX child),
  // and variant or data values when they are attribute values (variant="success").
  const looksLikeProse =
    (/^[A-Z]/.test(value.trim()) || /\s/.test(value.trim()) || childText) &&
    !/[[\]:/]|-\d/.test(value);
  return looksLikeProse;
}

function collectViolations(file: string): string[] {
  const text = readFileSync(file, "utf8");
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const where = (node: ts.Node) => {
    const { line } = source.getLineAndCharacterOfPosition(node.getStart(source));
    return `${relative(SRC_ROOT, file)}:${line + 1}`;
  };
  const violations: string[] = [];

  const visit = (node: ts.Node) => {
    if (ts.isJsxText(node)) {
      const words = englishWords(node.getText(source));
      if (words.length > 0) {
        violations.push(`${where(node)} text "${node.getText(source).trim()}"`);
      }
    } else if (ts.isJsxAttribute(node) && ATTRIBUTE_NAMES.has(node.name.getText(source))) {
      const init = node.initializer;
      if (init && ts.isStringLiteral(init) && englishWords(init.text).length > 0) {
        violations.push(`${where(node)} ${node.name.getText(source)}="${init.text}"`);
      }
    } else if (ts.isJsxExpression(node) && node.expression) {
      const expr = node.expression;
      if (ts.isStringLiteral(expr) || ts.isNoSubstitutionTemplateLiteral(expr)) {
        if (englishWords(expr.text).length > 0) {
          violations.push(`${where(node)} {"${expr.text}"}`);
        }
      }
    } else if (ts.isPropertyAssignment(node) && LABEL_PROPERTIES.has(node.name.getText(source))) {
      const init = node.initializer;
      if ((ts.isStringLiteral(init) || ts.isNoSubstitutionTemplateLiteral(init)) && englishWords(init.text).length > 0) {
        violations.push(`${where(node)} ${node.name.getText(source)}: "${init.text}"`);
      }
    }
    // A label key must have a Chinese value (nav items resolve labelKey at render).
    if (ts.isPropertyAssignment(node) && node.name.getText(source) === "labelKey") {
      const init = node.initializer;
      if (ts.isStringLiteral(init) && translations.zh[init.text] === undefined) {
        violations.push(`${where(node)} labelKey "${init.text}" has no zh value`);
      }
    }
    // A choice between two English-only literals shows English on the Chinese screen.
    const choice =
      ts.isJsxExpression(node) && node.expression && ts.isConditionalExpression(node.expression)
        ? node.expression
        : ts.isPropertyAssignment(node) && LABEL_PROPERTIES.has(node.name.getText(source)) && ts.isConditionalExpression(node.initializer)
          ? node.initializer
          : null;
    const childText = ts.isJsxExpression(node) && node.parent !== undefined && (ts.isJsxElement(node.parent) || ts.isJsxFragment(node.parent));
    if (choice && isEnglishOnlyLiteral(choice.whenTrue, childText) && isEnglishOnlyLiteral(choice.whenFalse, childText)) {
      violations.push(`${where(node)} English-only choice "${choice.whenTrue.getText(source)} : ${choice.whenFalse.getText(source)}"`);
    }
    // Mixed-language literals such as "Overview · 概览" show English in the Chinese screen.
    if (
      (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) &&
      CJK.test(node.text) &&
      englishWords(node.text).length > 0
    ) {
      violations.push(`${where(node)} mixed "${node.text}"`);
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return violations;
}

function translationKeysUsed(file: string): string[] {
  const text = readFileSync(file, "utf8");
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const keys: string[] = [];
  const visit = (node: ts.Node) => {
    if (
      ts.isCallExpression(node) &&
      ts.isIdentifier(node.expression) &&
      node.expression.text === "t" &&
      node.arguments[0] &&
      ts.isStringLiteral(node.arguments[0])
    ) {
      keys.push(node.arguments[0].text);
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return keys;
}

describe("Chinese UI localization coverage", () => {
  const files = sourceFiles(SRC_ROOT);

  it("has no English JSX text or label attributes outside the brand allowlist", () => {
    const violations = files.flatMap(collectViolations);
    expect(violations).toEqual([]);
  });

  it("defines every t() key used by the UI in the Chinese dictionary", () => {
    const missing = files.flatMap((file) =>
      translationKeysUsed(file)
        .filter((key) => translations.zh[key] === undefined)
        .map((key) => `${relative(SRC_ROOT, file)} "${key}"`),
    );
    expect(missing).toEqual([]);
  });

  it("translates every Chinese dictionary value that is English text", () => {
    const untranslated = Object.entries(translations.zh)
      .filter(([key, value]) => !UNTRANSLATED_KEYS.has(key) && englishWords(value).length > 0 && !/[一-鿿]/.test(value))
      .map(([key, value]) => `${key} = "${value}"`);
    expect(untranslated).toEqual([]);
  });
});
