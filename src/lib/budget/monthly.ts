import {
  detectRecurring,
  flowOf,
  lineActiveIn,
  monthlyEquivalent,
  type BudgetRow,
  type CatRow,
  type RecurringPayment,
  type TxRow,
} from "../analytics";
import { monthOf, monthsBetween, yearOf } from "../dates";
import { counterpartyKey } from "../rules/engine";
import type { BudgetType } from "../types";

// Month-by-month look at one calendar year. Only that year's transactions count, so older
// data from a different situation (another house, another job) never skews the result.

export interface YearWindow {
  year: number;
  /** Months of the year covered by data. */
  months: string[];
  /** Months that are complete, used for "typical month" figures. */
  fullMonths: string[];
  /** The running month, when the statements stop before its end. */
  partial: { month: string; through: string } | null;
  /** Number of months covered, counting the running month pro rata. */
  elapsed: number;
}

export const daysInMonth = (month: string) =>
  new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5, 7)), 0)).getUTCDate();

/** The last days of a month often have no transactions; allow a small gap. */
const MONTH_END_SLACK = 3;

export function yearWindow(txs: { date: string }[], year: number): YearWindow | null {
  if (!txs.length) return null;
  let first = txs[0].date;
  let last = txs[0].date;
  for (const t of txs) {
    if (t.date < first) first = t.date;
    if (t.date > last) last = t.date;
  }
  if (yearOf(first) > year || yearOf(last) < year) return null;
  const from = yearOf(first) === year ? monthOf(first) : `${year}-01`;
  const to = yearOf(last) === year ? monthOf(last) : `${year}-12`;
  const months = monthsBetween(from, to);
  const day = Number(last.slice(8, 10));
  const isPartial = monthOf(last) === to && day < daysInMonth(to) - MONTH_END_SLACK;
  return {
    year,
    months,
    fullMonths: isPartial ? months.slice(0, -1) : months,
    partial: isPartial ? { month: to, through: last } : null,
    elapsed: isPartial ? months.length - 1 + day / daysInMonth(to) : months.length,
  };
}

/**
 * How spending in a category behaves over the year:
 * - fixed: (nearly) the same amount in each of the last three full months
 * - flexible: most months, varying amounts
 * - irregular: only some months, e.g. quarterly bills or car repairs
 * - once: a single month; could be a yearly bill or a one-off
 * - unused: nothing (net) this year
 */
export type Pattern = "fixed" | "flexible" | "irregular" | "once" | "unused";

/**
 * - over: clearly over budget (at least € 10 and 10%); slight: over by less than that
 * - unbudgeted: money spent while no budget line was active
 */
export type CellStatus = "over" | "slight" | "ok" | "unbudgeted" | "empty";

export interface MonthCell {
  month: string;
  /** Positive = spent (expense) or received (income) */
  actual: number;
  /** Monthly equivalent of all active budget lines */
  budget: number;
  hasBudget: boolean;
  /** Amount above budget; for yearly and quarterly lines only once their year total is used up */
  over: number;
  status: CellStatus;
}

export interface CategoryYear {
  categoryId: number | null;
  name: string;
  group: string;
  kind: "income" | "expense";
  cells: MonthCell[];
  total: number;
  /** Per full month; bills paid early in a running month would distort it */
  average: number;
  /** Median of the full months */
  typical: number;
  activeMonths: number;
  monthsOver: number;
  highest: { month: string; amount: number } | null;
  pattern: Pattern;
  /** Suggested amount per month, rounded: the current price, a typical month or a reserve */
  suggested: number;
}

export function median(values: number[]): number {
  if (!values.length) return 0;
  const s = [...values].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? s[mid] : Math.round((s[mid - 1] + s[mid]) / 2);
}

function averagePerMonth(cells: { month: string; actual: number }[], window: YearWindow) {
  const full = cells.filter((c) => window.fullMonths.includes(c.month));
  const used = full.length ? full : cells;
  return Math.round(used.reduce((s, c) => s + c.actual, 0) / used.length);
}

export function classify(actuals: { month: string; actual: number }[], window: YearWindow) {
  const full = actuals.filter((a) => window.fullMonths.includes(a.month)).map((a) => a.actual);
  const active = actuals.filter((a) => a.actual > 0).length;
  const total = actuals.reduce((s, a) => s + a.actual, 0);
  if (total <= 0 || !active) return { pattern: "unused" as Pattern, perMonth: 0 };

  const recent = full.slice(-3);
  const mid = median(recent);
  const spread = Math.max(...recent) - Math.min(...recent);
  if (
    recent.length === 3 &&
    recent.every((v) => v > 0) &&
    spread <= Math.max(200, Math.round(mid * 0.05))
  )
    return { pattern: "fixed" as Pattern, perMonth: recent[2] };

  // With (almost) the whole year known, spread irregular costs over twelve months.
  const reserve = total / (window.fullMonths.length >= 11 ? 12 : window.elapsed);
  if (active === 1 && window.months.length > 1)
    return { pattern: "once" as Pattern, perMonth: reserve };
  if (!full.length || full.filter((v) => v > 0).length / full.length >= 0.6)
    return {
      pattern: "flexible" as Pattern,
      // A median skips over months without spending, so with gaps the average is fairer.
      perMonth: !full.length ? total : full.some((v) => v <= 0) ? reserve : median(full),
    };
  return { pattern: "irregular" as Pattern, perMonth: reserve };
}

function roundSuggestion(cents: number, pattern: Pattern, kind: "income" | "expense"): number {
  const step = pattern === "fixed" ? 100 : 500;
  // Careful side: spending up, income down.
  const steps = kind === "income" ? Math.floor(cents / step) : Math.ceil(cents / step);
  return Math.max(0, steps * step);
}

/** Every income and spending category with activity or a budget in the year, month by month. */
export function categoryYears(
  lines: BudgetRow[],
  txs: TxRow[],
  cats: Map<number, CatRow>,
  window: YearWindow,
): CategoryYear[] {
  const inYear = new Set(window.months);
  const actual = new Map<string, Map<string, number>>();
  const keyOf = (kind: string, id: number | null) => `${kind}:${id ?? "none"}`;
  const ids = new Map<string, { kind: "income" | "expense"; id: number | null }>();

  for (const tx of txs) {
    const month = monthOf(tx.date);
    if (!inYear.has(month)) continue;
    const kind = flowOf(tx, cats);
    if (kind === "transfer") continue;
    const id = tx.categoryId != null && cats.has(tx.categoryId) ? tx.categoryId : null;
    const key = keyOf(kind, id);
    ids.set(key, { kind, id });
    const row = actual.get(key) ?? new Map<string, number>();
    row.set(month, (row.get(month) ?? 0) + (kind === "expense" ? -tx.amount : tx.amount));
    actual.set(key, row);
  }

  const linesByKey = new Map<string, BudgetRow[]>();
  for (const line of lines) {
    const cat = line.categoryId != null ? cats.get(line.categoryId) : undefined;
    if (!cat || cat.kind === "transfer") continue;
    if (!window.months.some((m) => lineActiveIn(line, m))) continue;
    const key = keyOf(cat.kind, cat.id);
    ids.set(key, { kind: cat.kind, id: cat.id });
    linesByKey.set(key, [...(linesByKey.get(key) ?? []), line]);
  }

  const calendar = monthsBetween(`${window.year}-01`, `${window.year}-12`);
  const out: CategoryYear[] = [];
  for (const [key, { kind, id }] of ids) {
    const own = linesByKey.get(key) ?? [];
    const spent = actual.get(key);
    const monthly = own.filter((l) => l.frequency === "monthly");
    const periodic = own.filter((l) => l.frequency !== "monthly");
    // Yearly and quarterly lines are a pot for the year: paying the bill in one go is fine.
    let pot = periodic.reduce(
      (s, l) =>
        s + Math.round(monthlyEquivalent(l) * calendar.filter((m) => lineActiveIn(l, m)).length),
      0,
    );

    const cells = window.months.map((month): MonthCell => {
      const value = spent?.get(month) ?? 0;
      const activeLines = own.filter((l) => lineActiveIn(l, month));
      const budget = Math.round(activeLines.reduce((s, l) => s + monthlyEquivalent(l), 0));
      if (!activeLines.length)
        return {
          month,
          actual: value,
          budget: 0,
          hasBudget: false,
          over: 0,
          status: value > 0 ? "unbudgeted" : "empty",
        };
      const base = monthly.filter((l) => lineActiveIn(l, month)).reduce((s, l) => s + l.amount, 0);
      const extra = Math.max(0, value - base);
      const fromPot = Math.min(pot, extra);
      pot -= fromPot;
      const over = kind === "expense" ? extra - fromPot : 0;
      const clearly = over >= Math.max(1000, budget * 0.1);
      return {
        month,
        actual: value,
        budget,
        hasBudget: true,
        over,
        status: clearly ? "over" : over >= 100 ? "slight" : "ok",
      };
    });

    const cat = id != null ? cats.get(id) : undefined;
    const total = cells.reduce((s, c) => s + c.actual, 0);
    const highest = cells.reduce<CategoryYear["highest"]>(
      (max, c) => (c.actual > (max?.amount ?? 0) ? { month: c.month, amount: c.actual } : max),
      null,
    );
    const { pattern, perMonth } = classify(cells, window);
    out.push({
      categoryId: id,
      name: cat?.name ?? "Uncategorised",
      group: cat?.groupName ?? "Uncategorised",
      kind,
      cells,
      total,
      average: averagePerMonth(cells, window),
      typical: median(
        cells.filter((c) => window.fullMonths.includes(c.month)).map((c) => c.actual),
      ),
      activeMonths: cells.filter((c) => c.actual > 0).length,
      monthsOver: cells.filter((c) => c.status === "over").length,
      highest,
      pattern,
      suggested: roundSuggestion(perMonth, pattern, kind),
    });
  }
  return out.sort((a, b) => b.total - a.total);
}

/** Worth a budget line: at least € 10 a month, or € 100 in the year. */
export const isSignificant = (r: { total: number; average: number }) =>
  r.total >= 10_000 || r.average >= 1_000;

// --- Drill-down --------------------------------------------------------------------

export interface PayeeRow {
  key: string;
  name: string;
  monthTotal: number;
  monthCount: number;
  yearTotal: number;
  yearCount: number;
  /** Months with a payment */
  activeMonths: number;
  average: number;
}

/** Spending per payee for the given transactions, for one month next to the whole year. */
export function payees(txs: TxRow[], window: YearWindow, month: string): PayeeRow[] {
  const inYear = new Set(window.months);
  const rows = new Map<string, PayeeRow & { seen: Set<string>; byMonth: Map<string, number> }>();
  for (const tx of txs) {
    const m = monthOf(tx.date);
    if (!inYear.has(m)) continue;
    const key = counterpartyKey(tx);
    let row = rows.get(key);
    if (!row) {
      row = {
        key,
        name: tx.counterpartyName || tx.description.slice(0, 40) || "Unknown",
        monthTotal: 0,
        monthCount: 0,
        yearTotal: 0,
        yearCount: 0,
        activeMonths: 0,
        average: 0,
        seen: new Set(),
        byMonth: new Map(),
      };
      rows.set(key, row);
    }
    // Refunds lower the total but aren't a purchase.
    const purchase = tx.amount < 0 ? 1 : 0;
    row.yearTotal -= tx.amount;
    row.byMonth.set(m, (row.byMonth.get(m) ?? 0) - tx.amount);
    row.yearCount += purchase;
    if (purchase) row.seen.add(m);
    if (m === month) {
      row.monthTotal -= tx.amount;
      row.monthCount += purchase;
    }
  }
  return [...rows.values()]
    .map(({ seen, byMonth, ...r }) => ({
      ...r,
      activeMonths: seen.size,
      average: averagePerMonth(
        window.months.map((month) => ({ month, actual: byMonth.get(month) ?? 0 })),
        window,
      ),
    }))
    .sort((a, b) => b.monthTotal - a.monthTotal || b.yearTotal - a.yearTotal);
}

export interface MonthExplanation {
  count: number;
  averageAmount: number;
  usualCount: number;
  usualAmount: number;
  /** Difference with a usual month, split in buying more often and paying more each time */
  difference: number;
  fromCount: number;
  fromAmount: number;
}

/** Why a month differs from the other full months: more purchases, or dearer ones. */
export function explainMonth(
  txs: TxRow[],
  window: YearWindow,
  month: string,
): MonthExplanation | null {
  const others = window.fullMonths.filter((m) => m !== month);
  const otherSet = new Set(others);
  const sum = (rows: TxRow[]) => rows.reduce((s, t) => s - t.amount, 0);
  const purchases = txs.filter((t) => t.amount < 0);
  const now = purchases.filter((t) => monthOf(t.date) === month);
  const usual = purchases.filter((t) => otherSet.has(monthOf(t.date)));
  if (!others.length || !usual.length || !now.length) return null;
  const usualCount = usual.length / others.length;
  const usualAmount = sum(usual) / usual.length;
  const averageAmount = sum(now) / now.length;
  const difference = Math.round(sum(now) - usualCount * usualAmount);
  const fromCount = Math.round((now.length - usualCount) * usualAmount);
  return {
    count: now.length,
    averageAmount: Math.round(averageAmount),
    usualCount,
    usualAmount: Math.round(usualAmount),
    difference,
    fromCount,
    fromAmount: difference - fromCount,
  };
}

// --- Where to look for savings --------------------------------------------------------

export type SavingLead = {
  categoryId: number | null;
  /** Euros (cents) per month at stake */
  perMonth: number;
} & (
  | { type: "over"; name: string; monthsOver: number; monthsBudgeted: number }
  | { type: "price"; name: string; from: number; to: number; cadence: RecurringPayment["cadence"] }
  | { type: "stack"; name: string; payees: string[] }
);

/** Concrete starting points: structural overspending, price rises and stacked subscriptions. */
export function savingLeads(
  rows: CategoryYear[],
  txs: TxRow[],
  cats: Map<number, CatRow>,
  window: YearWindow,
): SavingLead[] {
  const leads: SavingLead[] = [];
  const full = new Set(window.fullMonths);
  for (const r of rows) {
    if (r.kind !== "expense") continue;
    const budgeted = r.cells.filter((c) => c.hasBudget && full.has(c.month));
    const monthsOver = budgeted.filter((c) => c.status === "over").length;
    if (monthsOver < 3) continue;
    const gap = budgeted.reduce((s, c) => s + c.actual - c.budget, 0) / budgeted.length;
    if (gap < 1000) continue;
    leads.push({
      type: "over",
      categoryId: r.categoryId,
      name: r.name,
      perMonth: Math.round(gap),
      monthsOver,
      monthsBudgeted: budgeted.length,
    });
  }

  const inYear = new Set(window.months);
  const recurring = detectRecurring(
    txs.filter((t) => inYear.has(monthOf(t.date))),
    cats,
  ).filter((r) => r.active);
  const byCategory = new Map<number | null, RecurringPayment[]>();
  for (const r of recurring) {
    byCategory.set(r.categoryId, [...(byCategory.get(r.categoryId) ?? []), r]);
    if (r.priceChange == null || r.priceChange < 0.01) continue;
    const from = Math.round(r.lastAmount / (1 + r.priceChange));
    const perMonth = Math.round(r.monthlyCost * (1 - from / r.lastAmount));
    if (perMonth < 100) continue;
    leads.push({
      type: "price",
      categoryId: r.categoryId,
      name: r.name,
      perMonth,
      from,
      to: r.lastAmount,
      cadence: r.cadence,
    });
  }
  for (const [categoryId, list] of byCategory) {
    if (categoryId == null || list.length < 2) continue;
    leads.push({
      type: "stack",
      categoryId,
      name: cats.get(categoryId)?.name ?? "Uncategorised",
      perMonth: list.reduce((s, r) => s + r.monthlyCost, 0),
      payees: list.map((r) => r.name),
    });
  }
  return leads.sort((a, b) => b.perMonth - a.perMonth);
}

// --- Next year's budget ------------------------------------------------------------------

export interface PlanRow {
  categoryId: number;
  name: string;
  group: string;
  kind: "income" | "expense";
  pattern: Pattern;
  /** Budget per month if nothing changes; null = no line for this category */
  current: number | null;
  currentLines: string[];
  typical: number;
  average: number;
  activeMonths: number;
  monthsOver: number;
  highest: CategoryYear["highest"];
  suggested: number;
  type: BudgetType;
  /** Ticked by default: only where the data leaves little to decide */
  preselect: boolean;
}

/** Year to base a plan on: the latest one with at least half a year of data. */
export function planBaseYear(lastDate: string): number {
  return Number(lastDate.slice(5, 7)) >= 7 ? yearOf(lastDate) : yearOf(lastDate) - 1;
}

export function planRows(
  rows: CategoryYear[],
  lines: BudgetRow[],
  cats: Map<number, CatRow>,
  startMonth: string,
): { rows: PlanRow[]; carried: { name: string; monthly: number }[] } {
  const active = lines.filter((l) => lineActiveIn(l, startMonth));
  const byCategory = new Map<number, BudgetRow[]>();
  const carried: { name: string; monthly: number }[] = [];
  for (const line of active) {
    const cat = line.categoryId != null ? cats.get(line.categoryId) : undefined;
    if (!cat || cat.kind === "transfer")
      carried.push({ name: line.name, monthly: Math.round(monthlyEquivalent(line)) });
    else byCategory.set(cat.id, [...(byCategory.get(cat.id) ?? []), line]);
  }

  const known = new Map(rows.filter((r) => r.categoryId != null).map((r) => [r.categoryId!, r]));
  const out: PlanRow[] = [];
  for (const id of new Set([...known.keys(), ...byCategory.keys()])) {
    const cat = cats.get(id);
    if (!cat || cat.kind === "transfer") continue;
    const own = byCategory.get(id) ?? [];
    const r = known.get(id);
    const current = own.length
      ? Math.round(own.reduce((s, l) => s + monthlyEquivalent(l), 0))
      : null;
    const pattern = r?.pattern ?? "unused";
    if (current == null && pattern === "unused") continue;
    const suggested = r?.suggested ?? 0;
    const regular = pattern === "fixed" || pattern === "flexible" || pattern === "irregular";
    out.push({
      categoryId: id,
      name: cat.name,
      group: cat.groupName,
      kind: cat.kind,
      pattern,
      current,
      currentLines: own.map((l) => l.name),
      typical: r?.typical ?? 0,
      average: r?.average ?? 0,
      activeMonths: r?.activeMonths ?? 0,
      monthsOver: r?.monthsOver ?? 0,
      highest: r?.highest ?? null,
      suggested,
      type: pattern === "fixed" ? "fixed" : "variable",
      // Raising a flexible budget to match overspending is the user's call, not a default.
      preselect:
        current == null
          ? regular && isSignificant(r!)
          : // A yearly or quarterly line already knows about months without a payment.
            pattern === "fixed" &&
            own.every((l) => l.frequency === "monthly") &&
            Math.abs(suggested - current) >= Math.max(200, current * 0.02),
    });
  }
  return {
    rows: out.sort(
      (a, b) =>
        Number(b.kind === "income") - Number(a.kind === "income") ||
        Math.max(b.current ?? 0, b.suggested) - Math.max(a.current ?? 0, a.suggested),
    ),
    carried,
  };
}
