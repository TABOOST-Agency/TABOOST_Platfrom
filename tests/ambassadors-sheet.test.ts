// Ambassadors page fed by the sheet's Ambassadors + Ambassadors-C tabs. Run: bun test
import { afterEach, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const root = join(import.meta.dir, "..");
const { core } = require(join(root, "js", "manager-hub.js"));
const { buildAmbassadors } = new Function(readFileSync(join(root, "scripts", "ambassadors-sync.gs"), "utf8") + "; return { buildAmbassadors };")();
const fallback = [...core.AMBASSADORS];
afterEach(() => core.AMBASSADORS.splice(0, core.AMBASSADORS.length, ...fallback));

const people = [
  ["Name", " Paypal Email ", "Short Name", "Phone #", "Discord", "Onboard Date", "Sign/Start Date", "Active", "Referrals", "Creators", "Dec 2026"],
  ["Boss (Test)", "boss@example.com", "Boss", "", "", "", "", "TRUE", "1", "1", "0"],
  ["Victoria Doe", "Vic@Example.com", "Victoria", "555-0100", "vic#1", "12/1/2026", "12/2/2026", "TRUE", "3", "3", "609.61"],
  ["Marco Roe", "roe@example.com", "", "", "", "", "", "TRUE", "", "", ""],
  ["Gone Person", "gone@example.com", "Gone", "", "", "", "", "FALSE", "", "", ""],
  ["", "", "", "", "", "", "", "", "", "", ""],
];
const links = [
  ["Ambassador (Email)", "CID", "Creator", "Linked"],
  ["vic@example.com", "7359134909191159814", "old.name", ""],
  ["vic@example.com", "", "two", ""],
  ["roe@example.com", "1234567890", "NOT LINKED", ""],
  ["gone@example.com", "", "three", ""],
  ["", "", "", ""],
];
const creators = () => [
  { cid: "7359134909191159814", user: "new.name", managers: ["LEVI"], manager: "LEVI", recruiter: "" },
  { cid: "2", user: "Two", managers: [], manager: "", recruiter: "" },
  { cid: "3", user: "three", managers: ["MARCO"], manager: "MARCO", recruiter: "MARCO" },
];
const users = (l: any[], tab: string) => core.rosterOf(l, tab, true).map((c: any) => c.user);

describe("export", () => {
  const out = buildAmbassadors(people, links);
  test("real, active ambassadors with their linked creators", () => {
    expect(out).toEqual([
      { name: "Victoria", creators: [{ cid: "7359134909191159814", user: "old.name" }, { cid: "", user: "two" }] },
      { name: "Marco", creators: [] },
    ]);
  });
  test("nothing private leaves the sheet", () => {
    expect(JSON.stringify(out)).not.toMatch(/@|555|609|Doe|vic#/);
  });
  test("a renamed column stops the export", () => {
    expect(() => buildAmbassadors([["Name"]], links)).toThrow("not found");
  });
});

describe("page", () => {
  test("tabs and creators come from the sheet; manager Marco's creators don't leak in", () => {
    const l = creators();
    expect(core.useAmbassadorSheet(l, buildAmbassadors(people, links))).toBe(true);
    expect(core.AMBASSADORS.map((t: any) => t.label)).toEqual(["Victoria", "Marco"]);
    expect(users(l, "VICTORIA")).toEqual(["new.name", "Two"]);
    expect(users(l, "MARCO")).toEqual([]);
    expect(users(l, "*")).toEqual(["new.name", "Two"]);
  });
  test("no file or no real ambassador yet: nothing changes", () => {
    for (const v of [null, [], {}]) {
      const l = creators();
      expect(core.useAmbassadorSheet(l, v)).toBe(false);
      expect(l).toEqual(creators());
      expect(core.AMBASSADORS.map((t: any) => t.label)).toEqual(["Victoria"]);
    }
  });
});

describe("push", () => {
  const src = readFileSync(join(root, "scripts", "ambassadors-sync.gs"), "utf8");
  const push = (writes: number[]) => {
    const res = (code: number) => ({ getResponseCode: () => code, getContentText: () => "{}" });
    let reads = 0;
    const fn = new Function("PropertiesService", "UrlFetchApp", "Utilities", src + "; return pushAmbassadors;")(
      { getScriptProperties: () => ({ getProperty: (k: string) => (k === "GITHUB_TOKEN" ? "x" : null) }) },
      { fetch: (_: string, o: any) => (o.method === "put" ? res(writes.shift()!) : (reads++, res(404))) },
      { sleep() {}, base64Encode: (s: string) => s, Charset: {} },
    );
    return { run: () => fn("[]"), reads: () => reads };
  };
  test("a 409 is read again and retried", () => {
    const p = push([409, 201]);
    expect(p.run()).toBe("pushed");
    expect(p.reads()).toBe(2);
  });
  test("it gives up loudly", () => {
    expect(push([409, 409, 409, 409]).run).toThrow("409");
    expect(push([500]).run).toThrow("500");
  });
});
