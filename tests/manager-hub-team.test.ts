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

describe("automatic ambassador links", () => {
  const agents = "Agent User,,,,Creators TM\nVic@Example.com,Victoria,12/1/2026,0,0\nb@example.com,Bryton,8/1/2023,0,0\n";
  const links = "Agent, Group ,CID,Creator\nvic@example.com,Agents,111,old.name\nvic@example.com,Agents,222,two\nb@example.com,Agents,333,three\n,,,\n";
  const list = () => [
    { cid: "111", user: "new.name", managers: [], manager: "", recruiter: "" },
    { cid: "222", user: "two", managers: ["LEVI"], manager: "LEVI", recruiter: "" },
    { cid: "333", user: "three", managers: ["BRYTON"], manager: "BRYTON", recruiter: "" },
    { cid: "444", user: "four", managers: ["VICTORIA"], manager: "VICTORIA", recruiter: "" },
    { cid: "", user: "blank", managers: [], manager: "", recruiter: "" },
  ];
  const users = (l: any[]) => core.rosterOf(l, "VICTORIA", true).map((c: any) => c.user);
  test("creators under Victoria's Backstage login link by id, typed ones still count", () => {
    const l = core.linkAmbassadors(list(), agents, links);
    expect(users(l)).toEqual(["new.name", "two", "four"]);
    expect(l[1].manager).toBe("LEVI + VICTORIA");
    expect(l[2].manager).toBe("BRYTON");
  });
  test("running twice adds nothing, and missing files change nothing", () => {
    const l = core.linkAmbassadors(core.linkAmbassadors(list(), agents, links), agents, links);
    expect(l[0].managers).toEqual(["VICTORIA"]);
    expect(users(core.linkAmbassadors(list(), "", ""))).toEqual(["four"]);
  });
});
