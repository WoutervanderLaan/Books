import { beforeEach, describe, expect, it } from "vitest";
import { catMap, type BudgetRow, type CatRow, type TxRow } from "@/lib/analytics";
import {
  categoryYears,
  explainMonth,
  payees,
  planBaseYear,
  planRows,
  savingLeads,
  yearWindow,
} from "@/lib/budget/monthly";
import { openDatabase, type DB } from "@/lib/db/connection";
import type { Account } from "@/lib/db/schema";
import { allCategories, createAccount } from "@/lib/services/accounts";
import { listBudgetLines, saveBudgetLine } from "@/lib/services/budget";
import { applyYearPlan, monthlyData, planData } from "@/lib/services/monthly";
import { addManualTransaction } from "@/lib/services/transactions";

const cat = (id: number, name: string, kind: CatRow["kind"] = "expense"): CatRow => ({
  id,
  name,
  groupName: "Group",
  kind,
  role: null,
});
const cats = catMap([
  cat(1, "Groceries"),
  cat(2, "Holidays"),
  cat(3, "Rent"),
  cat(4, "Car"),
  cat(5, "Salary", "income"),
  cat(6, "Savings", "transfer"),
]);
let nextId = 1;
const tx = (date: string, euros: number, categoryId: number | null, name = "Shop"): TxRow => ({
  id: nextId++,
  date,
  amount: Math.round(euros * 100),
  categoryId,
  counterpartyName: name,
  counterpartyIban: null,
  description: "",
});
const line = (categoryId: number | null, euros: number, extra: Partial<BudgetRow> = {}) =>
  ({
    id: nextId++,
    categoryId,
    name: "Line",
    amount: euros * 100,
    frequency: "monthly",
    type: "variable",
    startMonth: null,
    endMonth: null,
    ...extra,
  }) as BudgetRow;
const MONTHS = Array.from({ length: 12 }, (_, i) => `2026-${String(i + 1).padStart(2, "0")}`);
const byName = <T extends { name: string }>(rows: T[], name: string) =>
  rows.find((r) => r.name === name)!;

describe("yearWindow", () => {
  it("treats a month that stops early as running and counts it pro rata", () => {
    const w = yearWindow([{ date: "2025-06-01" }, { date: "2026-12-21" }], 2026)!;
    expect(w.months).toHaveLength(12);
    expect(w.fullMonths).toHaveLength(11);
    expect(w.partial).toEqual({ month: "2026-12", through: "2026-12-21" });
    expect(w.elapsed).toBeCloseTo(11 + 21 / 31);
  });

  it("accepts a few quiet days at the end of a month and handles other years", () => {
    const txs = [{ date: "2026-03-05" }, { date: "2026-04-28" }];
    expect(yearWindow(txs, 2026)).toMatchObject({
      months: ["2026-03", "2026-04"],
      partial: null,
      elapsed: 2,
    });
    expect(yearWindow(txs, 2025)).toBeNull();
    expect(yearWindow([], 2026)).toBeNull();
  });
});

describe("categoryYears", () => {
  it("flags months over a monthly budget and ignores small excess, transfers and other years", () => {
    const txs = [
      tx("2025-12-30", -900, 1),
      tx("2026-01-10", -100, 1),
      tx("2026-02-10", -150, 1),
      tx("2026-02-12", 20, 1), // refund
      tx("2026-03-10", -104, 1),
      tx("2026-03-31", -500, 6),
    ];
    const rows = categoryYears([line(1, 100)], txs, cats, yearWindow(txs, 2026)!);
    expect(rows).toHaveLength(1);
    expect(rows[0].cells.map((c) => [c.actual, c.over, c.status])).toEqual([
      [10000, 0, "ok"],
      [13000, 3000, "over"],
      [10400, 400, "slight"],
    ]);
    expect(rows[0]).toMatchObject({ total: 33400, monthsOver: 1 });
  });

  it("lets a yearly budget be spent in one month, and flags only what exceeds the year", () => {
    const txs = [
      tx("2026-01-05", -1, 1),
      tx("2026-05-05", -800, 2),
      tx("2026-07-05", -700, 2),
      tx("2026-12-31", -1, 1),
    ];
    const rows = categoryYears(
      [line(2, 1200, { frequency: "yearly" })],
      txs,
      cats,
      yearWindow(txs, 2026)!,
    );
    const cells = byName(rows, "Holidays").cells;
    expect(cells[4]).toMatchObject({ status: "ok", over: 0, budget: 10000 });
    expect(cells[6]).toMatchObject({ status: "over", over: 30000 });
  });

  it("leaves the running month out of averages", () => {
    const txs = [tx("2026-01-01", -100, 3), tx("2026-02-01", -100, 3), tx("2026-03-02", -100, 3)];
    const window = yearWindow(txs, 2026)!;
    expect(categoryYears([], txs, cats, window)[0].average).toBe(10000);
    expect(payees(txs, window, "2026-03")[0].average).toBe(10000);
  });

  it("marks spending outside a line's period as unbudgeted", () => {
    const txs = [tx("2026-01-10", -50, 1), tx("2026-02-27", -50, 1)];
    const rows = categoryYears(
      [line(1, 100, { startMonth: "2026-02" })],
      txs,
      cats,
      yearWindow(txs, 2026)!,
    );
    expect(rows[0].cells.map((c) => c.status)).toEqual(["unbudgeted", "ok"]);
  });

  it("recognises spending patterns and suggests a monthly amount", () => {
    const txs = [
      ...MONTHS.map((m, i) => tx(`${m}-01`, i < 6 ? -1000 : -1050.5, 3)),
      ...MONTHS.map((m, i) => tx(`${m}-28`, -(300 + ((i * 37) % 100)), 1)),
      tx("2026-03-10", -240, 4),
      tx("2026-08-10", -360, 4),
      tx("2026-07-10", -900, 2),
      ...MONTHS.map((m) => tx(`${m}-24`, 3007.5, 5)),
    ];
    const rows = categoryYears([], txs, cats, yearWindow(txs, 2026)!);
    expect(byName(rows, "Rent")).toMatchObject({ pattern: "fixed", suggested: 105100 });
    expect(byName(rows, "Groceries")).toMatchObject({ pattern: "flexible" });
    expect(byName(rows, "Groceries").suggested % 500).toBe(0);
    expect(byName(rows, "Car")).toMatchObject({ pattern: "irregular", suggested: 5000 });
    expect(byName(rows, "Holidays")).toMatchObject({ pattern: "once", suggested: 7500 });
    expect(byName(rows, "Salary")).toMatchObject({ pattern: "fixed", suggested: 300700 });
  });
});

describe("drill-down", () => {
  const txs = [
    tx("2026-01-05", -20, 1, "Alpha"),
    tx("2026-01-20", -20, 1, "Beta"),
    tx("2026-02-05", -20, 1, "Alpha"),
    tx("2026-02-20", -20, 1, "Beta"),
    tx("2026-03-05", -30, 1, "Alpha"),
    tx("2026-03-15", -30, 1, "Alpha"),
    tx("2026-03-31", -30, 1, "Beta"),
  ];
  const window = yearWindow(txs, 2026)!;

  it("splits the difference into buying more often and paying more", () => {
    expect(explainMonth(txs, window, "2026-03")).toEqual({
      count: 3,
      averageAmount: 3000,
      usualCount: 2,
      usualAmount: 2000,
      difference: 5000,
      fromCount: 2000,
      fromAmount: 3000,
    });
    expect(explainMonth(txs.slice(4), yearWindow(txs.slice(4), 2026)!, "2026-03")).toBeNull();
  });

  it("totals payees for the month next to the year", () => {
    expect(payees(txs, window, "2026-03")[0]).toMatchObject({
      name: "Alpha",
      monthTotal: 6000,
      monthCount: 2,
      yearTotal: 10000,
      yearCount: 4,
      activeMonths: 3,
    });
  });
});

describe("savingLeads", () => {
  it("finds structural overspending, price rises and stacked subscriptions", () => {
    const txs = [
      ...MONTHS.map((m) => tx(`${m}-28`, -140, 1, `Market ${m}`)),
      ...MONTHS.map((m, i) => tx(`${m}-05`, i < 6 ? -10 : -12, 4, "Stream One")),
      ...MONTHS.map((m) => tx(`${m}-07`, -8, 4, "Tunes Two")),
    ];
    const window = yearWindow(txs, 2026)!;
    const leads = savingLeads(categoryYears([line(1, 100)], txs, cats, window), txs, cats, window);
    expect(leads.map((l) => [l.type, l.perMonth])).toEqual([
      ["over", 4000],
      ["stack", 2000],
      ["price", 200],
    ]);
  });
});

describe("planRows", () => {
  it("only preselects clear cases and carries lines it can't propose", () => {
    const txs = [
      ...MONTHS.map((m) => tx(`${m}-01`, -1100, 3)),
      ...MONTHS.map((m, i) => tx(`${m}-28`, -(150 + ((i * 37) % 60)), 1)),
      tx("2026-03-10", -240, 4),
      tx("2026-08-10", -360, 4),
      tx("2026-07-10", -900, 2),
    ];
    const lines = [
      line(3, 1000),
      line(1, 100),
      line(6, 200, { name: "To savings" }),
      line(3, 999, { endMonth: "2026-06" }),
    ];
    const window = yearWindow(txs, 2026)!;
    const plan = planRows(categoryYears(lines, txs, cats, window), lines, cats, "2027-01");
    expect(plan.carried).toEqual([{ name: "To savings", monthly: 20000 }]);
    const pick = (n: string) => byName(plan.rows, n);
    expect(pick("Rent")).toMatchObject({ current: 100000, suggested: 110000, preselect: true });
    expect(pick("Groceries")).toMatchObject({ current: 10000, preselect: false });
    expect(pick("Car")).toMatchObject({ current: null, preselect: true });
    expect(pick("Holidays")).toMatchObject({ pattern: "once", preselect: false });
  });

  it("keeps a yearly line that is paid in instalments, and averages over months without spending", () => {
    const txs = [
      tx("2026-01-24", 3000, 5),
      ...MONTHS.slice(1, 11).map((m) => tx(`${m}-28`, -45, 4)),
      ...MONTHS.filter((_, i) => i % 3 !== 0).map((m, i) => tx(`${m}-10`, -(60 + i * 10), 1)),
    ];
    const lines = [line(4, 450, { frequency: "yearly" })];
    const window = yearWindow(txs, 2026)!;
    const plan = planRows(categoryYears(lines, txs, cats, window), lines, cats, "2027-01");
    expect(byName(plan.rows, "Car")).toMatchObject({ current: 3750, preselect: false });
    // € 760 over the year, not the € 90-ish of a month with spending
    expect(byName(plan.rows, "Groceries")).toMatchObject({ pattern: "flexible", suggested: 6500 });
  });

  it("plans from last year until half a year of new data is in", () => {
    expect(planBaseYear("2026-12-21")).toBe(2026);
    expect(planBaseYear("2027-02-10")).toBe(2026);
  });
});

describe("year plan in the database", () => {
  let db: DB;
  let account: Account;
  const id = (name: string) =>
    allCategories(db).find((c) => c.name === name && c.scope !== "business")!.id;
  const budget = (name: string, category: string, startMonth: string | null = null) =>
    saveBudgetLine(db, account.id, {
      name,
      categoryId: id(category),
      amount: 1000,
      frequency: "monthly",
      type: "fixed",
      startMonth,
    });

  beforeEach(() => {
    db = openDatabase(":memory:").db;
    account = createAccount(db, { name: "Main", kind: "personal" });
  });

  it("closes running lines in December, leaves the rest alone and can be saved again", () => {
    const other = createAccount(db, { name: "Other", kind: "personal" });
    saveBudgetLine(db, other.id, {
      name: "Other",
      categoryId: id("Groceries"),
      amount: 1,
      frequency: "monthly",
      type: "fixed",
    });
    budget("Video", "Streaming & subscriptions");
    budget("Music", "Streaming & subscriptions");
    budget("Rent", "Rent / mortgage");
    const change = { categoryId: id("Streaming & subscriptions"), type: "fixed" as const };

    applyYearPlan(db, account.id, 2027, [{ ...change, amount: 2500 }]);
    applyYearPlan(db, account.id, 2027, [{ ...change, amount: 3000 }]);
    expect(
      listBudgetLines(db, account.id).map((l) => [l.name, l.amount, l.startMonth, l.endMonth]),
    ).toEqual([
      ["Video", 1000, null, "2026-12"],
      ["Music", 1000, null, "2026-12"],
      ["Rent", 1000, null, null],
      ["Streaming & subscriptions", 3000, "2027-01", null],
    ]);
    expect(listBudgetLines(db, other.id)[0].endMonth).toBeNull();

    applyYearPlan(db, account.id, 2027, [{ ...change, amount: 0 }]);
    expect(listBudgetLines(db, account.id)).toHaveLength(3);
  });

  it("builds the month view and the plan from transactions", () => {
    expect(monthlyData(db, account)).toBeNull();
    expect(planData(db, account)).toBeNull();
    const add = (date: string, amount: number, category: string | null) =>
      addManualTransaction(db, account.id, {
        date,
        amount,
        counterpartyName: "Zzyzx",
        categoryId: category ? id(category) : null,
      });
    for (const m of MONTHS) add(`${m}-15`, -5000, "Groceries");
    add("2026-11-20", -30000, null);
    budget("Food", "Groceries");

    const data = monthlyData(db, account, "2026-11", String(id("Groceries")))!;
    expect(data.month).toBe("2026-11");
    expect(data.detail?.row.cell).toMatchObject({ actual: 5000, over: 4000, status: "over" });
    expect(data.detail?.transactions).toHaveLength(1);
    expect(data.uncategorised[0]).toMatchObject({ yearTotal: 30000 });
    expect(monthlyData(db, account, "1999-01")!.month).toBe("2026-12");

    const plan = planData(db, account)!;
    expect(plan).toMatchObject({ baseYear: 2026, planYear: 2027 });
    expect(plan.rows[0]).toMatchObject({ name: "Groceries", current: 1000, suggested: 5000 });
  });
});
