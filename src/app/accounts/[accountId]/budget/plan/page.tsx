import Link from "next/link";
import { Card, CardHeader, EmptyState, LinkButton, Notice } from "@/components/ui";
import { isSignificant } from "@/lib/budget/monthly";
import { formatDate, formatMonth } from "@/lib/dates";
import { formatMoney } from "@/lib/format";
import { getDb, requireAccount } from "@/lib/server";
import { planData } from "@/lib/services/monthly";
import { PlanForm } from "./plan-form";

export const metadata = { title: "Plan next year" };

export default async function PlanPage({ params }: PageProps<"/accounts/[accountId]/budget/plan">) {
  const { accountId } = await params;
  const account = requireAccount(accountId);
  const data = planData(getDb(), account);
  if (!data)
    return (
      <EmptyState
        title="Not enough data to plan with"
        action={<LinkButton href={`/accounts/${account.id}/import`}>Import</LinkButton>}
      >
        Import at least a few months of statements first.
      </EmptyState>
    );

  const { window, baseYear, planYear } = data;
  const open = data.uncategorised.filter((p) =>
    isSignificant({ total: p.yearTotal, average: p.average }),
  );
  return (
    <div className="space-y-6">
      {open.length ? (
        <Notice tone="warning">
          <span className="font-medium text-ink">
            {open.length} significant {open.length === 1 ? "payee has" : "payees have"} no category
          </span>{" "}
          and {open.length === 1 ? "is" : "are"} missing below:{" "}
          {open
            .slice(0, 4)
            .map((p) => `${p.name} (${formatMoney(p.yearTotal, { whole: true })})`)
            .join(", ")}
          .{" "}
          <Link
            className="text-accent hover:underline"
            href={`/accounts/${account.id}/transactions?category=none`}
          >
            Categorise them first
          </Link>
        </Notice>
      ) : null}
      <Card>
        <CardHeader
          title={`Monthly budget for ${planYear}`}
          description={`Based only on ${formatMonth(window.months[0])} – ${
            window.partial
              ? formatDate(window.partial.through)
              : formatMonth(window.months[window.months.length - 1])
          }. Ticked rows get the new amount from January ${planYear}; the others keep what they have. Your ${baseYear} budget stays as it is.`}
        />
        <PlanForm
          accountId={account.id}
          year={planYear}
          baseYear={baseYear}
          rows={data.rows}
          carried={data.carried}
          monthCount={window.months.length}
        />
      </Card>
    </div>
  );
}
