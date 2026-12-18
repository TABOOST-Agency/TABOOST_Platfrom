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
