// Dated tests for the cash bonus CLAIM window (js/creator-dashboard.js).
// The dashboard is a plain browser script with no exports, so it is loaded into a node:vm
// context with minimal browser stubs and the functions are read off that context.
// Run: bun test
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import vm from "node:vm";

const SRC = readFileSync(join(import.meta.dir, "..", "js", "creator-dashboard.js"), "utf8");

function loadDashboard(search = "") {
  const noop = () => {};
  const ctx: Record<string, any> = {
    console: { log: noop, warn: noop, error: noop, info: noop },
    document: { addEventListener: noop, getElementById: () => null, querySelector: () => null, querySelectorAll: () => [] },
    location: { search, href: "https://live.taboost.me/creator-dashboard.html" + search },
    URLSearchParams,
    setTimeout: noop,
    clearTimeout: noop,
  };
  ctx.window = ctx;
  vm.createContext(ctx);
  vm.runInContext(SRC, ctx, { filename: "creator-dashboard.js" });
  return ctx;
}

const dash = loadDashboard();
const cashbackWindowState: (now: Date, snap: string) => { inWindow: boolean; awaitingFinal: boolean } =
  dash.cashbackWindowState;
const resolveMonthBonus: (m: string, d: any) => number = dash.resolveMonthBonus;
const monthLabelToKey: (l: string) => string = dash.monthLabelToKey;

// Local noon avoids timezone/DST edge flakiness.
const at = (y: number, m: number, d: number) => new Date(y, m - 1, d, 12);

// [RULE] Open while the data's "Last Updated" date reads the 1st-5th of the current calendar month.
const table: Array<[string, Date, string, boolean, boolean]> = [
  // label,                                   real date,          data date,     open,  awaitingFinal
  ["real Dec 1, data Nov 30",                  at(2026, 12, 1),    "2026-11-30",  false, true],
  ["real Dec 1, data Dec 1",                   at(2026, 12, 1),    "2026-12-01",  true,  false],
  ["real Dec 2, data Dec 1",                   at(2026, 12, 2),    "2026-12-01",  true,  false],
  ["real Dec 5, data Dec 5",                   at(2026, 12, 5),    "2026-12-05",  true,  false],
  ["real Dec 6, data Dec 5 (a day behind)",    at(2026, 12, 6),    "2026-12-05",  true,  false],
  ["real Dec 6, data Dec 6",                   at(2026, 12, 6),    "2026-12-06",  false, false],
  ["real Dec 8, data Dec 5 (late upload)",     at(2026, 12, 8),    "2026-12-05",  true,  false],
  ["real Nov 30, data Nov 29 (last day)",      at(2026, 11, 30),   "2026-11-29",  false, false],
  ["real Nov 30, data Nov 30",                 at(2026, 11, 30),   "2026-11-30",  false, false],
  ["real Jan 1 2027, data Dec 31 2026",        at(2027, 1, 1),     "2026-12-31",  false, true],
  ["real Jan 2 2027, data Jan 1 2027",         at(2027, 1, 2),     "2027-01-01",  true,  false],
  ["real Mar 1 2028, data Feb 29 2028 (leap)", at(2028, 3, 1),     "2028-02-29",  false, true],
  ["blank snapshotDate",                       at(2026, 12, 2),    "",            false, false],
  ["garbage snapshotDate",                     at(2026, 12, 2),    "not-a-date",  false, false],
  ["US-format snapshotDate 12/01/2026",        at(2026, 12, 2),    "12/01/2026",  false, false],
];

describe("cashbackWindowState - dated table", () => {
  for (const [label, now, snap, open, awaiting] of table) {
    test(`${label} -> ${open ? "OPEN" : "closed"}${awaiting ? ", awaitingFinal" : ""}`, () => {
      expect(cashbackWindowState(now, snap)).toEqual({ inWindow: open, awaitingFinal: awaiting });
    });
  }
  test("undefined snapshotDate -> closed", () => {
    expect(cashbackWindowState(at(2026, 12, 2), undefined as any)).toEqual({ inWindow: false, awaitingFinal: false });
  });
});

describe("resolveMonthBonus", () => {
  const data = { snapshotMonth: "2026-12", bonus: "$300", lmBonus: "$1,234.50" };
  test("current snapshot month -> Bonus", () => expect(resolveMonthBonus("2026-12", data)).toBe(300));
  test("month before snapshot -> LM Bonus", () => expect(resolveMonthBonus("2026-11", data)).toBe(1234.5));
  test("two months back -> 0", () => expect(resolveMonthBonus("2026-10", data)).toBe(0));
  test("blank value -> 0", () => expect(resolveMonthBonus("2026-11", { ...data, lmBonus: "" })).toBe(0));
  test("blank month -> 0", () => expect(resolveMonthBonus("", data)).toBe(0));
  test("no data -> 0", () => expect(resolveMonthBonus("2026-11", null)).toBe(0));
  test('"$1,234.50" parses to 1234.5', () =>
    expect(resolveMonthBonus("2026-12", { ...data, bonus: "$1,234.50" })).toBe(1234.5));
  test("Jan snapshot -> Dec of prior year uses LM Bonus", () =>
    expect(resolveMonthBonus("2026-12", { snapshotMonth: "2027-01", bonus: "$5", lmBonus: "$750" })).toBe(750));
  test("Jan snapshot -> Dec of the SAME year is not matched", () =>
    expect(resolveMonthBonus("2027-12", { snapshotMonth: "2027-01", bonus: "$5", lmBonus: "$750" })).toBe(0));
});

describe("monthLabelToKey", () => {
  test('"Aug 2026" -> "2026-08"', () => expect(monthLabelToKey("Aug 2026")).toBe("2026-08"));
  test('"December 2026" -> "2026-12"', () => expect(monthLabelToKey("December 2026")).toBe("2026-12"));
  test("garbage -> ''", () => expect(monthLabelToKey("hello")).toBe(""));
  test("blank -> ''", () => expect(monthLabelToKey("")).toBe(""));
});

// applyCashbackState: freeze the context's clock, capture renderCashbackBox's arguments.
function runApply(now: Date, myData: any, search = "") {
  const ctx = loadDashboard(search);
  const RealDate = vm.runInContext("Date", ctx) as DateConstructor;
  const fixed = now.getTime();
  ctx.__FakeDate = class extends RealDate {
    constructor(...args: any[]) {
      if (args.length === 0) super(fixed);
      else super(...(args as [any]));
    }
    static now() { return fixed; }
  };
  let rendered: any[] | null = null;
  ctx.__renderStub = (...args: any[]) => { rendered = args; };
  // Reassign the script's globals from inside the context (setting ctx.x from outside does not
  // rebind a top-level function declaration under Bun's vm).
  vm.runInContext("Date = __FakeDate; renderCashbackBox = __renderStub;", ctx);
  ctx.applyCashbackState(myData);
  if (!rendered) throw new Error("renderCashbackBox was not called");
  const [amount, qualMonth, , , inWindow, awaitingFinal] = rendered;
  return { amount, qualMonth, inWindow, awaitingFinal, claimLive: ctx.__bonusClaimLive, hasBonus: ctx.__bonusHasBonus };
}

describe("applyCashbackState", () => {
  const creator = { username: "test", bonus: "$40", lmBonus: "$1,234.50" };

  test("real Dec 1, data Nov 30 -> closed, awaitingFinal; qual Nov from Bonus column", () => {
    const r = runApply(at(2026, 12, 1), { ...creator, snapshotDate: "2026-11-30", snapshotMonth: "2026-11" });
    expect(r).toMatchObject({ qualMonth: "2026-11", amount: 40, inWindow: false, awaitingFinal: true, claimLive: false });
  });
  test("real Dec 2, data Dec 1 -> open; qual Nov from LM Bonus", () => {
    const r = runApply(at(2026, 12, 2), { ...creator, snapshotDate: "2026-12-01", snapshotMonth: "2026-12" });
    expect(r).toMatchObject({ qualMonth: "2026-11", amount: 1234.5, inWindow: true, awaitingFinal: false, claimLive: true });
  });
  test("real Dec 6, data Dec 6 -> closed", () => {
    const r = runApply(at(2026, 12, 6), { ...creator, snapshotDate: "2026-12-06", snapshotMonth: "2026-12" });
    expect(r).toMatchObject({ qualMonth: "2026-11", amount: 1234.5, inWindow: false, awaitingFinal: false, claimLive: false });
  });
  test("real Jan 2 2027, data Jan 1 2027 -> open; qual Dec 2026", () => {
    const r = runApply(at(2027, 1, 2), { ...creator, snapshotDate: "2027-01-01", snapshotMonth: "2027-01" });
    expect(r).toMatchObject({ qualMonth: "2026-12", amount: 1234.5, inWindow: true, claimLive: true });
  });
  test("open window but $0 bonus -> not claim-live", () => {
    const r = runApply(at(2026, 12, 2), { ...creator, lmBonus: "", snapshotDate: "2026-12-01", snapshotMonth: "2026-12" });
    expect(r).toMatchObject({ amount: 0, inWindow: true, claimLive: false, hasBonus: false });
  });
});
