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
  const all = [creator(["DIEGO"]), creator(["DIEGO", "AARON"]), creator(["LEVI"]), creator([])];
  test("Victoria only; Diego is a manager, not an ambassador", () => {
    expect(core.AMBASSADORS.map((t: any) => t.label)).toEqual(["Victoria"]);
  });
  test("no manager's creators leak in while the sheet names no ambassador", () => {
    expect(core.rosterOf(all, "*", true)).toHaveLength(0);
    expect(core.rosterOf(all, "VICTORIA", true)).toHaveLength(0);
  });
  test("tabs fill once the sheet names Victoria, shared creators included", () => {
    const more = [...all, creator(["VICTORIA"]), creator(["DIEGO", "VICTORIA"])];
    expect(core.rosterOf(more, "VICTORIA", true)).toHaveLength(2);
    expect(core.rosterOf(more, "*", true)).toHaveLength(2);
  });
  test("the Manager Hub still has Diego, All and Other", () => {
    expect(core.rosterOf(all, "DIEGO")).toHaveLength(2);
    expect(core.rosterOf(all, "*")).toHaveLength(4);
    expect(core.rosterOf(all, "OTHER")).toHaveLength(1);
  });
});
