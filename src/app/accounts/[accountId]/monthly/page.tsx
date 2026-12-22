import Link from "next/link";
import { ChevronLeft, ChevronRight, TriangleAlert } from "lucide-react";
import { BudgetColumns } from "@/components/charts";
import {
  Badge,
  Card,
  CardBody,
  CardHeader,
  cn,
  EmptyState,
  LinkButton,
  Notice,
  StatTile,
  Table,
  td,
  tdNum,
  th,
  thNum,
} from "@/components/ui";
import { daysInMonth, isSignificant, type Pattern, type SavingLead } from "@/lib/budget/monthly";
import { formatDate, formatMonth } from "@/lib/dates";
import { formatMoney, formatNumber } from "@/lib/format";
import { getDb, requireAccount } from "@/lib/server";
import { categoriesFor } from "@/lib/services/accounts";
import { monthlyData, type MonthlyData } from "@/lib/services/monthly";
import { BudgetLineForm } from "../budget/budget-line-form";
import { WhatIf } from "./what-if";

export const metadata = { title: "Monthly" };

const euro = (cents: number) => formatMoney(cents, { whole: true });
const plain = (cents: number) => Math.round(cents / 100).toLocaleString("nl-NL");
const keyOf = (id: number | null) => String(id ?? "none");

const PATTERN_LABELS: Record<Pattern, string> = {
  fixed: "Every month, same amount",
  flexible: "Most months, varies",
  irregular: "Some months",
  once: "One month only",
  unused: "Nothing spent",
};

export default async function MonthlyPage({
  params,
  searchParams,
}: PageProps<"/accounts/[accountId]/monthly">) {
  const { accountId } = await params;
  const sp = await searchParams;
  const account = requireAccount(accountId);
  const db = getDb();
  const data = monthlyData(
    db,
    account,
    typeof sp.month === "string" ? sp.month : undefined,
    typeof sp.category === "string" ? sp.category : undefined,
  );
  if (!data)
    return (
      <EmptyState
        title="No transactions yet"
        action={<LinkButton href={`/accounts/${account.id}/import`}>Import</LinkButton>}
      >
        Import statements to compare each month with your budget.
      </EmptyState>
    );

  const { month, window, totals, expenses, detail } = data;
  const base = `/accounts/${account.id}/monthly`;
  const selectedKey = detail ? keyOf(detail.row.categoryId) : null;
  const href = (m: string, category: string | null = selectedKey) =>
    `${base}?month=${m}${category ? `&category=${category}#detail` : ""}`;
  const partial = window.partial?.month === month ? window.partial : null;

  const over = expenses
    .filter((r) => r.cell.status === "over" || r.cell.status === "slight")
    .sort((a, b) => b.cell.over - a.cell.over);
  const overTotal = over.reduce((s, r) => s + r.cell.over, 0);
  const unbudgeted = expenses.filter(
    (r) => r.categoryId != null && !r.cell.hasBudget && r.total > 0,
  );
  const reserve = unbudgeted.filter(isSignificant).sort((a, b) => b.suggested - a.suggested);
  const small = unbudgeted.filter((r) => !isSignificant(r));
  const unplanned = expenses
    .filter((r) => !r.cell.hasBudget)
    .reduce((s, r) => s + r.cell.actual, 0);
  const open = data.uncategorised.filter((p) =>
    isSignificant({ total: p.yearTotal, average: p.average }),
  );
  const categories = categoriesFor(db, account.kind);

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center gap-2">
        {data.previous ? (
          <LinkButton size="sm" href={href(data.previous)} aria-label="Previous month">
            <ChevronLeft className="size-4" aria-hidden />
          </LinkButton>
        ) : null}
        <h2 className="min-w-24 text-center text-base font-semibold text-ink">
          {formatMonth(month)}
        </h2>
        {data.next ? (
          <LinkButton size="sm" href={href(data.next)} aria-label="Next month">
            <ChevronRight className="size-4" aria-hidden />
          </LinkButton>
        ) : null}
        {partial ? (
          <Badge tone="warning">
            So far, until {formatDate(partial.through)}: compared with a full month&apos;s budget
          </Badge>
        ) : null}
      </div>

      {!data.hasBudget ? (
        <Notice tone="accent">
          There is no budget for this month, so nothing can be marked as overspent.{" "}
          <Link
            className="text-accent hover:underline"
            href={`/accounts/${account.id}/budget/plan`}
          >
            Make a budget from your own spending
          </Link>
        </Notice>
      ) : null}

      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <StatTile label="Income" value={euro(totals.income)} />
        <StatTile
          label="Spending"
          value={euro(totals.expenses)}
          hint={data.hasBudget ? `${euro(data.budgetTotal)} budgeted` : undefined}
        />
        <StatTile
          label={totals.net >= 0 ? "Left over" : "Spent more than earned"}
          value={euro(Math.abs(totals.net))}
        />
        <StatTile
          label="Over budget"
          value={data.hasBudget ? euro(overTotal) : "—"}
          hint={
            data.hasBudget
              ? `${over.length} ${over.length === 1 ? "category" : "categories"} · ${euro(unplanned)} spent without a budget`
              : undefined
          }
        />
      </div>

      <div className="grid gap-6 *:min-w-0 xl:grid-cols-2">
        <Card>
          <CardHeader
            title="Over budget this month"
            description="Pick a category to see why. Yearly and quarterly budgets only count as over once their year total is used up."
          />
          {over.length ? (
            <Table>
              <thead>
                <tr>
                  <th className={th}>Category</th>
                  <th className={thNum}>Spent</th>
                  <th className={thNum}>Budget</th>
                  <th className={thNum}>Over</th>
                  <th className={thNum}>Months over</th>
                </tr>
              </thead>
              <tbody>
                {over.map((r) => (
                  <tr key={keyOf(r.categoryId)}>
                    <td className={td}>
                      <Link
                        className="text-accent hover:underline"
                        href={href(month, keyOf(r.categoryId))}
                      >
                        {r.name}
                      </Link>
                    </td>
                    <td className={tdNum}>{euro(r.cell.actual)}</td>
                    <td className={`${tdNum} text-ink-2`}>{euro(r.cell.budget)}</td>
                    <td className={tdNum}>
                      <span
                        className={
                          r.cell.status === "over" ? "font-semibold text-critical-text" : undefined
                        }
                      >
                        {euro(r.cell.over)}
                      </span>
                    </td>
                    <td className={`${tdNum} text-ink-2`}>
                      {r.monthsOver} of {window.months.length}
                    </td>
                  </tr>
                ))}
              </tbody>
            </Table>
          ) : (
            <CardBody>
              <p className="text-sm text-muted">
                {data.hasBudget
                  ? "Every budgeted category stayed within its budget."
                  : "No budget to compare with yet."}
              </p>
            </CardBody>
          )}
        </Card>

        <Card>
          <CardHeader
            title="Not in your budget"
            description={`Significant spending in ${window.year} without a budget line, and what to set aside per month for it.`}
          />
          {reserve.length ? (
            <Table>
              <thead>
                <tr>
                  <th className={th}>Category</th>
                  <th className={thNum}>This month</th>
                  <th className={thNum}>{window.year}</th>
                  <th className={thNum}>Set aside / mo</th>
                  <th className={th}>
                    <span className="sr-only">Actions</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {reserve.map((r) => (
                  <tr key={keyOf(r.categoryId)}>
                    <td className={td}>
                      <Link
                        className="text-accent hover:underline"
                        href={href(month, keyOf(r.categoryId))}
                      >
                        {r.name}
                      </Link>
                      <span className="block text-xs text-muted">
                        {PATTERN_LABELS[r.pattern]}
                        {r.pattern === "once" ? ": yearly or a one-off?" : ""}
                      </span>
                    </td>
                    <td className={tdNum}>{r.cell.actual ? euro(r.cell.actual) : "—"}</td>
                    <td className={`${tdNum} text-ink-2`}>{euro(r.total)}</td>
                    <td className={`${tdNum} font-semibold`}>{euro(r.suggested)}</td>
                    <td className={`${td} text-right`}>
                      <BudgetLineForm
                        accountId={account.id}
                        categories={categories}
                        label="Budget"
                        defaults={{
                          name: r.name,
                          categoryId: r.categoryId,
                          amount: r.suggested,
                          type: r.pattern === "fixed" ? "fixed" : "variable",
                          startMonth: month,
                        }}
                      />
                    </td>
                  </tr>
                ))}
              </tbody>
            </Table>
          ) : (
            <CardBody>
              <p className="text-sm text-muted">All significant categories have a budget.</p>
            </CardBody>
          )}
          {small.length ? (
            <p className="px-5 py-3 text-xs text-muted">
              Plus {small.length} small {small.length === 1 ? "category" : "categories"}, together{" "}
              {euro(small.reduce((s, r) => s + r.average, 0))} per month on average.
            </p>
          ) : null}
          {open.length ? (
            <div className="px-5 py-4">
              <p className="text-sm font-medium text-ink">Still without a category</p>
              <ul className="mt-2 space-y-1.5 text-sm">
                {open.slice(0, 6).map((p) => (
                  <li key={p.key} className="flex justify-between gap-3">
                    <Link
                      className="truncate text-accent hover:underline"
                      href={`/accounts/${account.id}/transactions?category=none&q=${encodeURIComponent(p.name)}`}
                    >
                      {p.name}
                    </Link>
                    <span className="shrink-0 text-ink-2 tabular">
                      {euro(p.yearTotal)} in {p.activeMonths}{" "}
                      {p.activeMonths === 1 ? "month" : "months"}
                    </span>
                  </li>
                ))}
              </ul>
            </div>
          ) : null}
        </Card>
      </div>

      {detail ? (
        <Detail
          data={data}
          detail={detail}
          accountId={account.id}
          closeHref={`${base}?month=${month}`}
        />
      ) : null}

      <YearGrid data={data} href={href} selectedKey={selectedKey} />

      <Card>
        <CardHeader
          title="Where to look for savings"
          description={`Starting points from ${window.year}, with the amount per month they involve.`}
        />
        {data.leads.length ? (
          <Table>
            <tbody>
              {data.leads.map((l) => (
                <tr key={`${l.type}-${keyOf(l.categoryId)}-${l.name}`}>
                  <td className={td}>
                    <Link
                      className="text-accent hover:underline"
                      href={href(month, keyOf(l.categoryId))}
                    >
                      {l.name}
                    </Link>
                    <span className="block text-xs text-muted">{leadText(l)}</span>
                  </td>
                  <td className={tdNum}>
                    <span className="font-semibold">{formatMoney(l.perMonth)}</span>
                    <span className="block text-xs text-muted">
                      {l.type === "stack" ? "per month in total" : "per month extra"}
                    </span>
                  </td>
                </tr>
              ))}
            </tbody>
          </Table>
        ) : (
          <CardBody>
            <p className="text-sm text-muted">
              No structural overspending, price increases or stacked subscriptions found.
            </p>
          </CardBody>
        )}
      </Card>
    </div>
  );
}

function leadText(l: SavingLead): string {
  if (l.type === "over")
    return `Over budget in ${l.monthsOver} of ${l.monthsBudgeted} full months. Spend less, or budget for it.`;
  if (l.type === "price")
    return `Price went from ${formatMoney(l.from)} to ${formatMoney(l.to)}. Worth comparing or renegotiating?`;
  return `${l.payees.length} fixed payments: ${l.payees.join(", ")}. Do you use them all?`;
}

function YearGrid({
  data,
  href,
  selectedKey,
}: {
  data: MonthlyData;
  href: (month: string, category?: string | null) => string;
  selectedKey: string | null;
}) {
  const { window, month } = data;
  const rows = data.expenses.filter((r) => r.total !== 0 || r.cells.some((c) => c.hasBudget));
  const cellTotals = window.months.map((_, i) => rows.reduce((s, r) => s + r.cells[i].actual, 0));
  const sum = (pick: (r: (typeof rows)[number]) => number) => rows.reduce((s, r) => s + pick(r), 0);
  return (
    <Card>
      <CardHeader
        title={`${window.year} month by month`}
        description="Whole euros. Pick any amount to see what's behind it."
      />
      <div className="flex flex-wrap gap-x-4 gap-y-1 px-5 pb-3 text-xs text-ink-2">
        <span className="flex items-center gap-1.5">
          <OverMark /> clearly over budget (at least € 10 and 10%)
        </span>
        <span className="flex items-center gap-1.5">
          <span className="border-b-2 border-dotted border-warning">123</span> no budget that month
        </span>
      </div>
      <Table>
        <thead>
          <tr>
            <th className={cn(th, "sticky left-0 z-10 bg-surface")}>Category</th>
            {window.months.map((m) => (
              <th key={m} className={cn(thNum, "px-1.5!")}>
                <Link
                  href={href(m)}
                  aria-current={m === month ? "date" : undefined}
                  className={cn("hover:underline", m === month && "font-semibold text-accent")}
                >
                  {formatMonth(m, { short: true })}
                  {window.partial?.month === m ? "*" : ""}
                </Link>
              </th>
            ))}
            <th className={cn(thNum, "px-1.5!")}>Average</th>
            <th className={cn(thNum, "px-1.5!")}>Budget</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => {
            const key = keyOf(r.categoryId);
            return (
              <tr key={key} className={key === selectedKey ? "bg-accent-soft" : undefined}>
                <td
                  className={cn(
                    td,
                    "sticky left-0 z-10 max-w-44 truncate",
                    key === selectedKey ? "bg-accent-soft" : "bg-surface",
                  )}
                >
                  <Link className="hover:underline" href={href(month, key)}>
                    {r.name}
                  </Link>
                </td>
                {r.cells.map((c) => (
                  <td
                    key={c.month}
                    className={cn(tdNum, "px-1.5!", c.month === month && "bg-surface-2")}
                  >
                    {c.actual === 0 ? (
                      <span className="text-muted">·</span>
                    ) : (
                      <Link
                        href={href(c.month, key)}
                        title={cellTitle(r.name, c)}
                        className={cn(
                          "inline-flex items-center gap-0.5 whitespace-nowrap hover:underline",
                          c.status === "over" && "font-semibold text-critical-text",
                          c.status === "unbudgeted" && "border-b-2 border-dotted border-warning",
                        )}
                      >
                        {c.status === "over" ? <OverMark /> : null}
                        {plain(c.actual)}
                      </Link>
                    )}
                  </td>
                ))}
                <td className={cn(tdNum, "px-1.5! text-ink-2")}>{plain(r.average)}</td>
                <td className={cn(tdNum, "px-1.5! text-ink-2")}>
                  {r.cell.hasBudget ? plain(r.cell.budget) : "—"}
                </td>
              </tr>
            );
          })}
          <tr className="font-semibold">
            <td className={cn(td, "sticky left-0 z-10 bg-surface")}>Total</td>
            {cellTotals.map((t, i) => (
              <td key={window.months[i]} className={cn(tdNum, "px-1.5!")}>
                {plain(t)}
              </td>
            ))}
            <td className={cn(tdNum, "px-1.5!")}>{plain(sum((r) => r.average))}</td>
            <td className={cn(tdNum, "px-1.5!")}>{plain(sum((r) => r.cell.budget))}</td>
          </tr>
        </tbody>
      </Table>
      <p className="px-5 py-3 text-xs text-muted">
        Budget is the one for {formatMonth(month)}.
        {window.partial
          ? ` * Data until ${formatDate(window.partial.through)}; averages leave this month out.`
          : ""}
      </p>
    </Card>
  );
}

const OverMark = () => (
  <TriangleAlert className="size-3 shrink-0 text-critical-text" aria-label="Over budget" />
);

function cellTitle(name: string, c: MonthlyData["expenses"][number]["cell"]) {
  const spent = `${name}, ${formatMonth(c.month)}: ${formatMoney(c.actual)}`;
  if (!c.hasBudget) return `${spent}, no budget`;
  return `${spent} of ${formatMoney(c.budget)}${c.over > 0 ? `, ${formatMoney(c.over)} over` : ""}`;
}

function Detail({
  data,
  detail,
  accountId,
  closeHref,
}: {
  data: MonthlyData;
  detail: NonNullable<MonthlyData["detail"]>;
  accountId: number;
  closeHref: string;
}) {
  const { month, window } = data;
  const { row, explanation: e, transactions } = detail;
  const { cell } = row;
  const budget = cell.hasBudget ? cell.budget : null;
  const shownPayees = detail.payees.slice(0, 12);
  const from = `${month}-01`;
  const to = `${month}-${daysInMonth(month)}`;
  return (
    <Card id="detail" className="scroll-mt-4">
      <CardHeader
        title={`${row.name} in ${formatMonth(month)}`}
        description={
          budget != null
            ? `${formatMoney(cell.actual)} spent of ${formatMoney(budget)} budget. A typical month is ${formatMoney(row.typical)}.`
            : `${formatMoney(cell.actual)} spent, no budget. A typical month is ${formatMoney(row.typical)}.`
        }
        action={
          <div className="flex gap-2">
            <LinkButton
              size="sm"
              href={`/accounts/${accountId}/transactions?category=${keyOf(row.categoryId)}&from=${from}&to=${to}`}
            >
              Edit transactions
            </LinkButton>
            <LinkButton size="sm" variant="ghost" href={closeHref} scroll={false}>
              Close
            </LinkButton>
          </div>
        }
      />
      <CardBody className="grid gap-6 *:min-w-0 lg:grid-cols-2">
        <BudgetColumns
          selected={month}
          data={row.cells.map((c) => ({
            month: c.month,
            actual: c.actual,
            budget: c.hasBudget ? c.budget : null,
          }))}
        />
        <div className="space-y-4">
          {e ? (
            <div className="text-sm text-ink-2">
              <p className="font-medium text-ink">
                {Math.abs(e.difference) < 100
                  ? "A usual month"
                  : `${euro(Math.abs(e.difference))} ${e.difference > 0 ? "more" : "less"} than a usual month`}
              </p>
              <ul className="mt-1.5 list-disc space-y-1 pl-5">
                <li>
                  {e.count} {e.count === 1 ? "payment" : "payments"}, usually{" "}
                  {formatNumber(e.usualCount)}: {effect(e.fromCount)}
                </li>
                <li>
                  {formatMoney(e.averageAmount)} on average, usually {formatMoney(e.usualAmount)}:{" "}
                  {effect(e.fromAmount)}
                </li>
              </ul>
              <p className="mt-1.5 text-xs text-muted">
                Usual = average of the other full months in {window.year}, before refunds.
                {window.partial?.month === month ? " This month isn't complete yet." : ""}
              </p>
            </div>
          ) : (
            <p className="text-sm text-muted">
              No payments this month, or no other full month to compare with.
            </p>
          )}
          {e && row.pattern !== "fixed" ? (
            <WhatIf
              key={`${keyOf(row.categoryId)}-${month}`}
              usualCount={e.usualCount}
              usualAmount={e.usualAmount}
              budget={budget}
            />
          ) : null}
        </div>
      </CardBody>
      <div className="grid *:min-w-0 lg:grid-cols-2">
        <Table>
          <thead>
            <tr>
              <th className={th}>Payee</th>
              <th className={thNum}>This month</th>
              <th className={thNum}>Average / mo</th>
              <th className={thNum}>{window.year}</th>
            </tr>
          </thead>
          <tbody>
            {shownPayees.map((p) => (
              <tr key={p.key}>
                <td className={td}>
                  <span className="block max-w-48 truncate">{p.name}</span>
                </td>
                <td className={tdNum}>
                  {p.monthTotal ? formatMoney(p.monthTotal) : "—"}
                  {p.monthCount > 1 ? (
                    <span className="block text-xs text-muted">{p.monthCount}×</span>
                  ) : null}
                </td>
                <td className={`${tdNum} text-ink-2`}>{formatMoney(p.average)}</td>
                <td className={`${tdNum} text-ink-2`}>
                  {euro(p.yearTotal)}
                  <span className="block text-xs text-muted">{p.yearCount}×</span>
                </td>
              </tr>
            ))}
            {detail.payees.length > shownPayees.length ? (
              <tr>
                <td className={`${td} text-xs text-muted`} colSpan={4}>
                  and {detail.payees.length - shownPayees.length} more
                </td>
              </tr>
            ) : null}
          </tbody>
        </Table>
        <Table>
          <thead>
            <tr>
              <th className={th}>Largest payments</th>
              <th className={th}>Date</th>
              <th className={thNum}>Amount</th>
            </tr>
          </thead>
          <tbody>
            {transactions.slice(0, 12).map((t) => (
              <tr key={t.id}>
                <td className={td}>
                  <span className="block max-w-56 truncate" title={t.description}>
                    {t.counterpartyName || t.description || "Unknown"}
                  </span>
                </td>
                <td className={`${td} whitespace-nowrap text-ink-2`}>{formatDate(t.date)}</td>
                <td className={tdNum}>{formatMoney(-t.amount)}</td>
              </tr>
            ))}
            {!transactions.length ? (
              <tr>
                <td className={`${td} text-muted`} colSpan={3}>
                  No payments in {formatMonth(month)}.
                </td>
              </tr>
            ) : null}
          </tbody>
        </Table>
      </div>
    </Card>
  );
}

function effect(cents: number) {
  if (Math.abs(cents) < 100) return "no real difference";
  return `${euro(Math.abs(cents))} ${cents > 0 ? "more" : "less"}`;
}
