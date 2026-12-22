"use client";

import { useState, useTransition } from "react";
import Link from "next/link";
import { saveYearPlanAction } from "@/app/actions/budget";
import { FormMessage } from "@/components/form-bits";
import { Button, cn, Input, Table, td, tdNum, th, thNum } from "@/components/ui";
import type { PlanRow } from "@/lib/budget/monthly";
import { formatMonth } from "@/lib/dates";
import type { ActionResult } from "@/lib/form";
import { formatMoney, parseMoneyInput } from "@/lib/format";

const euro = (cents: number) => formatMoney(cents, { whole: true });
const toInput = (cents: number) =>
  (cents % 100 ? (cents / 100).toFixed(2) : String(cents / 100)).replace(".", ",");

function reason(r: PlanRow, monthCount: number): string {
  const peak = r.highest ? `${euro(r.highest.amount)} in ${formatMonth(r.highest.month)}` : "";
  const missed =
    r.monthsOver >= 3 ? ` Over budget in ${r.monthsOver} of ${monthCount} months.` : "";
  if (r.pattern === "fixed") return "Same amount every month; uses the latest one.";
  if (r.pattern === "flexible") return `Typical month; highest was ${peak}.${missed}`;
  if (r.pattern === "irregular")
    return `Paid in ${r.activeMonths} of ${monthCount} months; year total spread out. Highest ${peak}.${missed}`;
  if (r.pattern === "once")
    return r.current == null
      ? `Only ${peak}. Yearly? Tick it. One-off? Leave it.`
      : `Only ${peak}; amount is that spread over the year.`;
  return "Budgeted, but nothing booked. Tick to drop it.";
}

export function PlanForm({
  accountId,
  year,
  baseYear,
  rows,
  carried,
  monthCount,
}: {
  accountId: number;
  year: number;
  baseYear: number;
  rows: PlanRow[];
  carried: { name: string; monthly: number }[];
  monthCount: number;
}) {
  const [draft, setDraft] = useState(() =>
    Object.fromEntries(
      rows.map((r) => [r.categoryId, { on: r.preselect, amount: toInput(r.suggested) }]),
    ),
  );
  const [result, setResult] = useState<ActionResult | null>(null);
  const [pending, startTransition] = useTransition();

  // Rows may appear after saving; those start unticked.
  const draftOf = (r: PlanRow) =>
    draft[r.categoryId] ?? { on: false, amount: toInput(r.suggested) };
  const parsed = (r: PlanRow) => {
    const cents = parseMoneyInput(draftOf(r).amount);
    return cents != null && cents >= 0 ? cents : null;
  };
  const planned = (r: PlanRow) => (draftOf(r).on ? (parsed(r) ?? 0) : (r.current ?? 0));
  const update = (r: PlanRow, patch: Partial<{ on: boolean; amount: string }>) => {
    setResult(null);
    setDraft((d) => ({ ...d, [r.categoryId]: { ...draftOf(r), ...patch } }));
  };

  const income = rows.filter((r) => r.kind === "income");
  const expense = rows.filter((r) => r.kind === "expense");
  const incomeTotal = income.reduce((s, r) => s + planned(r), 0);
  const expenseTotal = expense.reduce((s, r) => s + planned(r), 0);
  const carriedTotal = carried.reduce((s, c) => s + c.monthly, 0);
  const left = incomeTotal - expenseTotal - carriedTotal;
  const ticked = rows.filter((r) => draftOf(r).on);
  const invalid = ticked.some((r) => parsed(r) == null);

  const save = () =>
    startTransition(async () => {
      setResult(
        await saveYearPlanAction(
          accountId,
          year,
          ticked.map((r) => ({ categoryId: r.categoryId, amount: parsed(r)!, type: r.type })),
        ),
      );
    });

  const section = (title: string, list: PlanRow[]) =>
    list.length ? (
      <tbody>
        <tr>
          <td
            colSpan={6}
            className="border-b border-line bg-surface-2 px-5 py-1.5 text-xs font-semibold text-ink-2"
          >
            {title}
          </td>
        </tr>
        {list.map((r) => {
          const d = draftOf(r);
          return (
            <tr key={r.categoryId}>
              <td className={td}>
                <label className="flex items-start gap-2.5">
                  <input
                    type="checkbox"
                    className="mt-0.5 size-4 accent-accent"
                    checked={d.on}
                    onChange={(e) => update(r, { on: e.target.checked })}
                  />
                  <span>
                    {r.name}
                    <span className="block text-xs text-muted">{reason(r, monthCount)}</span>
                    {d.on && r.currentLines.length > 1 ? (
                      <span className="block text-xs text-warning-text">
                        Replaces {r.currentLines.length} lines: {r.currentLines.join(", ")}
                      </span>
                    ) : null}
                  </span>
                </label>
              </td>
              <td className={`${tdNum} text-ink-2`}>{euro(r.typical)}</td>
              <td className={`${tdNum} text-ink-2`}>{euro(r.average)}</td>
              <td className={tdNum}>{r.current != null ? euro(r.current) : "—"}</td>
              <td className={cn(td, "w-32")}>
                <Input
                  className={cn("text-right tabular", !d.on && "text-muted")}
                  inputMode="decimal"
                  aria-label={`${r.name}: amount per month in ${year}`}
                  aria-invalid={d.on && parsed(r) == null}
                  value={d.amount}
                  onChange={(e) => update(r, { amount: e.target.value, on: true })}
                />
              </td>
              <td className={`${tdNum} font-semibold`}>{euro(planned(r))}</td>
            </tr>
          );
        })}
      </tbody>
    ) : null;

  return (
    <>
      <Table>
        <thead>
          <tr>
            <th className={th}>Category</th>
            <th className={thNum}>Typical month</th>
            <th className={thNum}>Average</th>
            <th className={thNum}>Budget now</th>
            <th className={thNum}>New amount (€)</th>
            <th className={thNum}>{year}</th>
          </tr>
        </thead>
        {section("Income", income)}
        {section("Spending", expense)}
      </Table>
      {carried.length ? (
        <p className="px-5 pt-3 text-xs text-muted">
          Also continuing: {carried.map((c) => `${c.name} (${euro(c.monthly)})`).join(", ")}.
        </p>
      ) : null}
      <div className="sticky bottom-0 flex flex-wrap items-center justify-between gap-4 rounded-b-xl border-t border-line bg-surface px-5 py-4">
        <p className="text-sm text-ink-2">
          Per month in {year}: income <strong className="text-ink">{euro(incomeTotal)}</strong>,
          spending <strong className="text-ink">{euro(expenseTotal + carriedTotal)}</strong>,{" "}
          {left >= 0 ? "left over" : "short"}{" "}
          <strong className={left >= 0 ? "text-good-text" : "text-critical-text"}>
            {euro(Math.abs(left))}
          </strong>
        </p>
        <div className="flex items-center gap-3">
          <FormMessage state={result} />
          <Link
            className="text-sm text-accent hover:underline"
            href={`/accounts/${accountId}/budget`}
          >
            {result?.ok ? "View budget" : `Back to ${baseYear} budget`}
          </Link>
          <Button variant="primary" onClick={save} disabled={pending || !ticked.length || invalid}>
            {pending ? "Saving…" : `Set ${ticked.length} for ${year}`}
          </Button>
        </div>
      </div>
    </>
  );
}
