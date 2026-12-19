import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { ACTION_LABELS, BREAKDOWN_ORDER, rangeLabel, type ActivityAction, type GoalMetric } from "@grove/core";
import { getCtx } from "../../../../lib/services/ctx";
import { getMemberActivity, getPerformance } from "../../../../lib/services/performance";
import { GoalsEditor } from "../../../../components/app/GoalsEditor";

export const metadata: Metadata = { title: "Performance details" };

const dayLabel = (d: string) => new Date(`${d}T12:00:00Z`).toLocaleDateString("en-US", { weekday: "long", month: "short", day: "numeric", timeZone: "UTC" });

export default async function MemberPerformancePage({ params, searchParams }: { params: Promise<{ userId: string }>; searchParams: Promise<{ from?: string; to?: string }> }) {
  const ctx = await getCtx();
  const { userId: raw } = await params;
  const userId = decodeURIComponent(raw);
  const sp = await searchParams;
  let detail, perf;
  try {
    [detail, perf] = await Promise.all([getMemberActivity(ctx, { userId, from: sp.from, to: sp.to }), getPerformance(ctx, { from: sp.from, to: sp.to })]);
  } catch {
    notFound();
  }
  const m = perf.report.members.find((x) => x.id === userId);
  if (!m) notFound();
  const actions = BREAKDOWN_ORDER.filter((a) => (m.byAction[a] ?? 0) + (m.previous.byAction[a] ?? 0) > 0);
  const byDay = new Map<string, typeof detail.rows>();
  for (const r of detail.rows) byDay.set(r.day, [...(byDay.get(r.day) ?? []), r]);
  const back = `/performance?from=${detail.range.from}&to=${detail.range.to}`;
  const goalValues: Partial<Record<GoalMetric, number>> = {};
  // Goals on the report are scaled to the range; the editor needs the weekly numbers, so it only shows them for a full week.
  if (perf.report.fullWeek) for (const g of m.goals) goalValues[g.metric] = g.target;

  return (
    <div className="space-y-8">
      <div>
        <Link href={back} className="text-sm font-semibold underline">Back to {perf.canSeeAll ? "team performance" : "my performance"}</Link>
        <h1 className="mt-2 text-3xl font-bold">{m.name}</h1>
        <p className="mt-1 text-sm text-muted">{rangeLabel(detail.range)}. {m.activities} activities, {m.tasksCompleted} tasks completed, {m.open} open, {m.overdue} overdue.</p>
      </div>

      {actions.length > 0 && (
        <div className="card overflow-x-auto p-4">
          <table className="w-full text-sm">
            <caption className="pb-2 text-left font-semibold">Breakdown</caption>
            <thead className="text-left text-xs text-muted">
              <tr><th className="py-1 font-semibold">Activity</th><th className="py-1 text-right font-semibold">This period</th><th className="py-1 text-right font-semibold">Last period</th></tr>
            </thead>
            <tbody>
              {actions.map((a: ActivityAction) => (
                <tr key={a} className="border-t border-line">
                  <td className="py-1.5">{ACTION_LABELS[a]}</td>
                  <td className="py-1.5 text-right font-semibold">{m.byAction[a] ?? 0}</td>
                  <td className="py-1.5 text-right text-muted">{m.previous.byAction[a] ?? 0}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {perf.canSetGoals && (perf.report.fullWeek ? (
        <GoalsEditor userId={m.id} name={m.name} initial={goalValues} />
      ) : (
        <p className="card p-4 text-sm text-muted">Pick a single week to edit goals. <Link className="underline" href={`/performance/${encodeURIComponent(m.id)}`}>This week</Link></p>
      ))}

      <section aria-labelledby="h-log" className="space-y-4">
        <h2 id="h-log" className="text-lg font-bold">What {m.name} did</h2>
        {byDay.size === 0 && <p className="card p-6 text-center text-sm text-muted">Nothing recorded in this period.</p>}
        {[...byDay.entries()].map(([day, rows]) => (
          <div key={day} className="card p-4">
            <h3 className="text-sm font-bold">{dayLabel(day)} <span className="font-normal text-muted">({rows.length})</span></h3>
            <ul className="mt-2 space-y-1.5 text-sm">
              {rows.map((r) => (
                <li key={r.id} className="flex flex-wrap items-baseline gap-x-2">
                  <span className="pill bg-surface-2 text-muted">{r.action ? (ACTION_LABELS[r.action as ActivityAction] ?? r.action) : r.type}</span>
                  {r.contactId ? <Link className="font-semibold underline" href={`/businesses/${r.contactId}`}>{r.contactName}</Link> : r.contactName ? <span className="font-semibold">{r.contactName}</span> : <span className="text-muted">Outside Grove</span>}
                  <span className="text-muted">{r.body}</span>
                </li>
              ))}
            </ul>
          </div>
        ))}
        {detail.rows.length >= 300 && <p className="text-xs text-muted">Showing the latest 300. Pick a shorter range to see the rest.</p>}
      </section>
    </div>
  );
}
