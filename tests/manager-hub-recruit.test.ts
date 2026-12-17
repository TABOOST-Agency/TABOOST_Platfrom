// Handle normalization for the Manager Hub "Add Recruit" form (js/manager-hub.js core).
// Run: bun test
import { describe, expect, test } from "bun:test";
import { join } from "node:path";

const { core } = require(join(import.meta.dir, "..", "js", "manager-hub.js"));

describe("normalizeHandle", () => {
  test("strips leading @ and whitespace, lowercases", () => {
    expect(core.normalizeHandle("  @Some.Name_1 ")).toBe("some.name_1");
    expect(core.normalizeHandle("@@creator")).toBe("creator");
    expect(core.normalizeHandle("creator")).toBe("creator");
  });
  test("accepts a pasted TikTok profile link", () => {
    expect(core.normalizeHandle("https://www.tiktok.com/@some.name?lang=en")).toBe("some.name");
  });
  test("rejects empty or invalid handles", () => {
    expect(core.normalizeHandle("")).toBe("");
    expect(core.normalizeHandle("@")).toBe("");
    expect(core.normalizeHandle("bad name")).toBe("");
    expect(core.normalizeHandle("x")).toBe("");
    expect(core.normalizeHandle("a".repeat(25))).toBe("");
  });
});
