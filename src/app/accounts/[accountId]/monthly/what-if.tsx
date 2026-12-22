"use client";

import { useState } from "react";
import { formatMoney, formatNumber } from "@/lib/format";

/** "What if I did this less often, or cheaper?" for one category, in euros per month. */
export function WhatIf({
  usualCount,
  usualAmount,
  budget,
}: {
  usualCount: number;
  usualAmount: number;
  budget: number | null;
}) {
  const baseCount = Math.max(1, Math.round(usualCount));
  const baseAmount = Math.max(1, Math.round(usualAmount / 100));
  const [count, setCount] = useState(baseCount);
  const [amount, setAmount] = useState(baseAmount);
  const usual = Math.round(usualCount * usualAmount);
  // An untouched slider keeps the exact usual value instead of its rounded position.
  const result = Math.round(
    (count === baseCount ? usualCount : count) *
      (amount === baseAmount ? usualAmount : amount * 100),
  );
  const saving = usual - result;

  return (
    <div className="rounded-lg bg-surface-2 p-4">
      <p className="text-sm font-medium text-ink">What if…</p>
      <p className="mt-0.5 text-xs text-muted">
        Usual month: {formatNumber(usualCount)}× {formatMoney(usualAmount)}
      </p>
      <div className="mt-3 grid gap-4 sm:grid-cols-2">
        <label className="block text-sm text-ink-2">
          <span className="flex justify-between">
            Times per month <span className="font-medium text-ink tabular">{count}×</span>
          </span>
          <input
            type="range"
            className="mt-1 w-full accent-accent"
            min={0}
            max={Math.max(4, baseCount * 2)}
            value={count}
            onChange={(e) => setCount(Number(e.target.value))}
          />
        </label>
        <label className="block text-sm text-ink-2">
          <span className="flex justify-between">
            Average amount{" "}
            <span className="font-medium text-ink tabular">
              {formatMoney(amount * 100, { whole: true })}
            </span>
          </span>
          <input
            type="range"
            className="mt-1 w-full accent-accent"
            min={0}
            max={baseAmount * 2}
            value={amount}
            onChange={(e) => setAmount(Number(e.target.value))}
          />
        </label>
      </div>
      <p className="mt-3 text-sm text-ink" role="status">
        <span className="font-semibold">{formatMoney(result, { whole: true })} per month</span>
        {Math.round(saving / 100) !== 0 ? (
          <span className={saving > 0 ? "text-good-text" : "text-critical-text"}>
            {" "}
            · {formatMoney(Math.abs(saving), { whole: true })} {saving > 0 ? "less" : "more"} than
            usual
          </span>
        ) : null}
        {budget != null ? (
          <span className="text-ink-2">
            {" "}
            · {result <= budget ? "within" : "over"} your {formatMoney(budget, { whole: true })}{" "}
            budget
          </span>
        ) : null}
      </p>
    </div>
  );
}
