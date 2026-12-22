import { eq } from "drizzle-orm";
import { catMap, flowOf, lineActiveIn, totals } from "../analytics";
import {
  categoryYears,
  explainMonth,
  payees,
  planBaseYear,
  planRows,
  savingLeads,
  yearWindow,
} from "../budget/monthly";
import { addMonths, monthOf, monthsBetween, yearOf } from "../dates";
import type { DB } from "../db/connection";
import { budgetLines, categories, type Account } from "../db/schema";
import type { BudgetType } from "../types";
import { allCategories } from "./accounts";
import { listBudgetLines } from "./budget";
import { toRow } from "./dashboard";
import { allTransactions } from "./transactions";

/** Everything for the Monthly tab: one month against the budget, in the context of its year. */
export function monthlyData(db: DB, account: Account, monthKey?: string, categoryKey?: string) {
  const all = allTransactions(db, account.id).map(toRow); // sorted by date
  if (!all.length) return null;
  const first = monthOf(all[0].date);
  const last = monthOf(all[all.length - 1].date);
  const month = monthKey && monthsBetween(first, last).includes(monthKey) ? monthKey : last;
  const window = yearWindow(all, yearOf(month))!;
  const cats = catMap(allCategories(db));
  const lines = listBudgetLines(db, account.id);
  const rows = categoryYears(lines, all, cats, window);
  const expenses = rows
    .filter((r) => r.kind === "expense")
    .map((r) => ({ ...r, cell: r.cells.find((c) => c.month === month)! }));

  const inYear = all.filter((t) => yearOf(t.date) === window.year);
  const inCategory = (id: number | null) =>
    inYear.filter((t) => flowOf(t, cats) === "expense" && (t.categoryId ?? null) === id);
  const selected =
    categoryKey == null
      ? undefined
      : expenses.find((r) => String(r.categoryId ?? "none") === categoryKey);
  const selectedTxs = selected ? inCategory(selected.categoryId) : [];

  return {
    month,
    previous: month > first ? addMonths(month, -1) : null,
    next: month < last ? addMonths(month, 1) : null,
    window,
    totals: totals(
      inYear.filter((t) => monthOf(t.date) === month),
      cats,
    ),
    budgetTotal: expenses.reduce((s, r) => s + r.cell.budget, 0),
    hasBudget: lines.some((l) => lineActiveIn(l, month)),
    expenses,
    uncategorised: payees(inCategory(null), window, month),
    leads: savingLeads(rows, inYear, cats, window),
    detail: selected
      ? {
          row: selected,
          payees: payees(selectedTxs, window, month),
          explanation: explainMonth(selectedTxs, window, month),
          transactions: selectedTxs
            .filter((t) => monthOf(t.date) === month)
            .sort((a, b) => a.amount - b.amount),
        }
      : null,
  };
}

export type MonthlyData = NonNullable<ReturnType<typeof monthlyData>>;

/** Proposal for next year's monthly budget, based on this year only. */
export function planData(db: DB, account: Account) {
  const all = allTransactions(db, account.id).map(toRow);
  if (!all.length) return null;
  const baseYear = planBaseYear(all[all.length - 1].date);
  const window = yearWindow(all, baseYear);
  if (!window) return null;
  const cats = catMap(allCategories(db));
  const lines = listBudgetLines(db, account.id);
  const years = categoryYears(lines, all, cats, window);
  const open = all.filter(
    (t) => t.categoryId == null && yearOf(t.date) === baseYear && flowOf(t, cats) === "expense",
  );
  return {
    baseYear,
    planYear: baseYear + 1,
    window,
    ...planRows(years, lines, cats, `${baseYear + 1}-01`),
    uncategorised: payees(open, window, window.months[window.months.length - 1]).sort(
      (a, b) => b.yearTotal - a.yearTotal,
    ),
  };
}

export interface PlanChange {
  categoryId: number;
  /** Cents per month; 0 = no budget for this category any more */
  amount: number;
  type: BudgetType;
}

/**
 * Sets one monthly line per category from January of `year`. Lines already running are closed
 * the month before, so earlier months keep the budget they had. Saving twice replaces the plan.
 */
export function applyYearPlan(
  db: DB,
  accountId: number,
  year: number,
  changes: PlanChange[],
): number {
  const start = `${year}-01`;
  const end = addMonths(start, -1);
  const names = new Map(
    db
      .select()
      .from(categories)
      .all()
      .map((c) => [c.id, c.name]),
  );
  const unique = [...new Map(changes.map((c) => [c.categoryId, c])).values()].filter((c) =>
    names.has(c.categoryId),
  );
  db.transaction((tx) => {
    const lines = tx.select().from(budgetLines).where(eq(budgetLines.accountId, accountId)).all();
    for (const change of unique) {
      for (const line of lines) {
        if (line.categoryId !== change.categoryId || !lineActiveIn(line, start)) continue;
        if (line.startMonth === start)
          tx.delete(budgetLines).where(eq(budgetLines.id, line.id)).run();
        else tx.update(budgetLines).set({ endMonth: end }).where(eq(budgetLines.id, line.id)).run();
      }
      if (change.amount > 0)
        tx.insert(budgetLines)
          .values({
            accountId,
            categoryId: change.categoryId,
            name: names.get(change.categoryId)!,
            amount: change.amount,
            frequency: "monthly",
            type: change.type,
            startMonth: start,
          })
          .run();
    }
  });
  return unique.length;
}
