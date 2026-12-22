// Manager Hub switcher tabs: Dylan's creators were handed to Diego (Dec 2026).
// Run: bun test
import { describe, expect, test } from "bun:test";
import { join } from "node:path";

const { core } = require(join(import.meta.dir, "..", "js", "manager-hub.js"));
const diego = core.teamOf("DIEGO");
const creator = (managers: string[], recruiter = "") => ({ managers, recruiter });

describe("team tabs", () => {
  test("Diego replaces the Dylan tab", () => {
    expect(core.TEAM.map((t: any) => t.label)).toEqual(["Marco", "Skyler", "Levi", "Diego", "Other"]);
    expect(core.teamOf("DYLAN")).toBeUndefined();
  });
  test("Diego's tab shows Diego's creators and any still listed under Dylan", () => {
    expect(core.isTeam(creator(["DIEGO"]), diego.alias)).toBe(true);
    expect(core.isTeam(creator(["DYLAN"]), diego.alias)).toBe(true);
    expect(core.isTeam(creator(["DYLAN", "BRYTON"]), diego.alias)).toBe(true);
    expect(core.isTeam(creator(["BRYTON"], "DIEGO"), diego.alias)).toBe(true);
    expect(core.isTeam(creator(["LEVI"]), diego.alias)).toBe(false);
  });
});

describe("ambassador tabs", () => {
  const all = [creator(["DIEGO"]), creator(["DIEGO", "AARON"]), creator(["DYLAN"]), creator(["LEVI"]), creator([])];
  test("Victoria and Diego", () => {
    expect(core.AMBASSADORS.map((t: any) => t.label)).toEqual(["Victoria", "Diego"]);
  });
  test("All = ambassadors' creators only, shared creators included", () => {
    expect(core.rosterOf(all, "*", true)).toHaveLength(3);
    expect(core.rosterOf(all, "DIEGO", true)).toHaveLength(3);
  });
  test("Victoria is empty until the sheet names their creators, then fills by itself", () => {
    expect(core.rosterOf(all, "VICTORIA", true)).toHaveLength(0);
    expect(core.rosterOf([...all, creator(["VICTORIA"])], "VICTORIA", true)).toHaveLength(1);
    expect(core.rosterOf([...all, creator(["VICTORIA"])], "*", true)).toHaveLength(4);
  });
  test("the Manager Hub's All and Other tabs are unchanged", () => {
    expect(core.rosterOf(all, "*")).toHaveLength(5);
    expect(core.rosterOf(all, "OTHER")).toHaveLength(1);
  });
});
