// 200K monthly diamonds (Ambassador program, proposed $100 bonus) in the Manager Hub milestones.
// Run: bun test
import { describe, expect, test } from "bun:test";
import { join } from "node:path";

const { core } = require(join(import.meta.dir, "..", "js", "manager-hub.js"));

const creator = (diamonds: number) => ({
  user: "someone", score: 10, days: 0, daysGoal: 0, hours: 0, hrsGoal: 0,
  diamonds, tierGoal: 0,
});
const dia = (d: number) => core.milestonesFor(creator(d), null).filter((m: any) => m.kind === "dia");

describe("200K diamonds milestone", () => {
  test("the line is 200,000", () => {
    expect(core.DIA_BONUS).toBe(200000);
  });
  test("170K up to just under 200K is 'about to hit'", () => {
    expect(dia(170000)).toHaveLength(1);
    expect(dia(170000)[0].state).toBe("about");
    expect(dia(170000)[0].gap).toBe(30000);
    expect(dia(170000)[0].title).toBe("30K diamonds from 200K this month");
    expect(dia(199999)).toHaveLength(1);
  });
  test("below 170K or at/over 200K adds nothing", () => {
    expect(dia(169999)).toHaveLength(0);
    expect(dia(200000)).toHaveLength(0);
    expect(dia(450000)).toHaveLength(0);
    expect(dia(0)).toHaveLength(0);
  });
});
