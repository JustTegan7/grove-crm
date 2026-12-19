import type { Metadata } from "next";
import Link from "next/link";
import { Progress } from "@mantine/core";
import { ACTION_LABELS, BREAKDOWN_ORDER, addDays, changeLabel, rangeLabel, weekOf, type DayRange } from "@grove/core";
import { getCtx } from "../../../lib/services/ctx";
import { getPerformance } from "../../../lib/services/performance";

export const metadata: Metadata = { title: "Team performance" };

const q = (r: DayRange) => `from=${r.from}&to=${r.to}`;

function Change({ now, before }: { now: number; before: number }) {
  const label = changeLabel(now, before);
  const tone = now > before ? "text-accent" : now < before ? "text-red-600 dark:text-red-400" : "text-muted";
  return <span className={`text-xs font-semibold ${tone}`} title={`Previous period: ${before}`}>{label} vs last</span>;
}

function Stat({ label, value, before, hint }: { label: string; value: number; before?: number; hint?: string }) {
  return (
    <div className="card p-4">
      <p className="text-xs font-semibold uppercase tracking-wider text-muted">{label}</p>
      <p className="mt-1 text-3xl font-bold">{value}</p>
      {before != null ? <Change now={value} before={before} /> : <span className="text-xs text-muted">{hint}</span>}
    </div>
  );
}

export default async function PerformancePage({ searchParams }: { searchParams: Promise<{ from?: string; to?: string }> }) {
  const ctx = await getCtx();
  const sp = await searchParams;
  let data;
  try {
    data = await getPerformance(ctx, { from: sp.from, to: sp.to });
  } catch (e) {
    return (
      <div>
        <h1 className="text-3xl font-bold">Team performance</h1>
        <p className="card mt-6 p-6 text-sm">{e instanceof Error && !e.message.includes("SQL") ? e.message : "That date range did not work."} <Link className="underline" href="/performance">Back to this week</Link></p>
      </div>
    );
  }
  const { report, canSeeAll } = data;
  const r = report.range;
  const thisWeek = weekOf(ctx.today);
  const prevWeek = weekOf(addDays(r.from, -7));
  const nextWeek = weekOf(addDays(r.from, 7));
  const t = report.team;
  const originTotal = t.origin.human + t.origin.automated + t.origin.untracked;
  const pct = (n: number) => (originTotal ? Math.round((n / originTotal) * 100) : 0);
  const topActions = BREAKDOWN_ORDER.filter((a) => !a.startsWith("task.") && (t.byAction[a] ?? 0) + (t.previous.byAction[a] ?? 0) > 0);

  return (
    <div className="space-y-8">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="text-3xl font-bold">{canSeeAll ? "Team performance" : "My performance"}</h1>
          <p className="mt-1 text-sm text-muted">
            {rangeLabel(r)}
            {report.fullWeek ? "" : " (custom range)"}. Compared with {rangeLabel(report.previousRange)}.
          </p>
        </div>
        <nav aria-label="Pick a week" className="flex flex-wrap items-center gap-2">
          <Link className="btn btn-ghost" href={`/performance?${q(prevWeek)}`}>Previous week</Link>
          {r.from !== thisWeek.from || r.to !== thisWeek.to ? <Link className="btn btn-ghost" href="/performance">This week</Link> : null}
          {nextWeek.from <= thisWeek.from && <Link className="btn btn-ghost" href={`/performance?${q(nextWeek)}`}>Next week</Link>}
          {canSeeAll && <Link className="btn btn-soft" href="/reviews">Meeting reviews</Link>}
        </nav>
      </div>

      <form method="get" className="card flex flex-wrap items-end gap-3 p-4" aria-label="Custom date range">
        <label className="text-sm font-semibold">
          From
          <input type="date" name="from" defaultValue={r.from} className="input mt-1 block" />
        </label>
        <label className="text-sm font-semibold">
          To
          <input type="date" name="to" defaultValue={r.to} className="input mt-1 block" />
        </label>
        <button className="btn btn-primary" type="submit">Show range</button>
        <p className="text-xs text-muted">Weeks run Monday to Sunday in {ctx.workspace.timezone.replace(/_/g, " ")}. Up to 92 days.</p>
      </form>

      <section aria-labelledby="h-team" className="space-y-4">
        <h2 id="h-team" className="text-lg font-bold">{canSeeAll ? "Team totals" : "Totals"}</h2>
        <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
          <Stat label="Activities" value={t.activities} before={t.previous.activities} />
          <Stat label="Tasks completed" value={t.tasksCompleted} before={t.previous.tasksCompleted} />
          <Stat label="Open tasks" value={t.open} hint="Right now" />
          <Stat label="Overdue" value={t.overdue} hint="Right now" />
        </div>

        {canSeeAll && originTotal > 0 && (
          <div className="card space-y-2 p-4">
            <p className="text-sm font-semibold">Who did the work</p>
            <div className="flex h-3 overflow-hidden rounded-full bg-surface-2" role="img" aria-label={`People ${pct(t.origin.human)} percent, automatic ${pct(t.origin.automated)} percent, before tracking ${pct(t.origin.untracked)} percent`}>
              <div className="bg-accent" style={{ width: `${pct(t.origin.human)}%` }} />
              <div className="bg-sky-500" style={{ width: `${pct(t.origin.automated)}%` }} />
              <div className="bg-line" style={{ width: `${pct(t.origin.untracked)}%` }} />
            </div>
            <p className="flex flex-wrap gap-x-4 text-xs text-muted">
              <span><span className="mr-1 inline-block size-2 rounded-full bg-accent" />People {t.origin.human}</span>
              <span><span className="mr-1 inline-block size-2 rounded-full bg-sky-500" />Automatic {t.origin.automated}</span>
              {t.origin.untracked > 0 && <span><span className="mr-1 inline-block size-2 rounded-full bg-line" />Before tracking {t.origin.untracked}</span>}
            </p>
            <p className="text-xs text-muted">Automatic emails, website demo requests and replies never count toward anyone&apos;s numbers.</p>
          </div>
        )}

        {topActions.length > 0 && (
          <div className="card overflow-x-auto p-4">
            <table className="w-full text-sm">
              <caption className="pb-2 text-left font-semibold">By activity</caption>
              <thead className="text-left text-xs text-muted">
                <tr><th className="py-1 font-semibold">Activity</th><th className="py-1 text-right font-semibold">This period</th><th className="py-1 text-right font-semibold">Last period</th></tr>
              </thead>
              <tbody>
                {topActions.map((a) => (
                  <tr key={a} className="border-t border-line">
                    <td className="py-1.5">{ACTION_LABELS[a]}</td>
                    <td className="py-1.5 text-right font-semibold">{t.byAction[a] ?? 0}</td>
                    <td className="py-1.5 text-right text-muted">{t.previous.byAction[a] ?? 0}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <section aria-labelledby="h-people" className="space-y-3">
        <h2 id="h-people" className="text-lg font-bold">{canSeeAll ? "Each person" : "Your week"}</h2>
        <ul className="grid gap-3 md:grid-cols-2">
          {report.members.map((m) => (
            <li key={m.id} className="card space-y-3 p-4">
              <div className="flex items-baseline justify-between gap-2">
                <h3 className="font-bold">{m.name}</h3>
                <Link className="text-sm font-semibold underline" href={`/performance/${encodeURIComponent(m.id)}?${q(r)}`}>Details</Link>
              </div>
              <dl className="grid grid-cols-4 gap-2 text-center">
                <div><dt className="text-xs text-muted">Activities</dt><dd className="text-xl font-bold">{m.activities}</dd><Change now={m.activities} before={m.previous.activities} /></div>
                <div><dt className="text-xs text-muted">Tasks done</dt><dd className="text-xl font-bold">{m.tasksCompleted}</dd><Change now={m.tasksCompleted} before={m.previous.tasksCompleted} /></div>
                <div><dt className="text-xs text-muted">Open</dt><dd className="text-xl font-bold">{m.open}</dd></div>
                <div><dt className="text-xs text-muted">Overdue</dt><dd className={`text-xl font-bold ${m.overdue ? "text-red-600 dark:text-red-400" : ""}`}>{m.overdue}</dd></div>
              </dl>
              {m.activities === 0 && m.tasksCompleted === 0 && <p className="text-sm text-muted">Nothing recorded in this period.</p>}
              {m.goals.length > 0 && (
                <div className="space-y-2">
                  <p className="text-xs font-semibold uppercase tracking-wider text-muted">Goals{report.fullWeek ? "" : " (scaled to this range)"}</p>
                  {m.goals.map((g) => (
                    <div key={g.metric}>
                      <div className="flex justify-between text-sm"><span>{g.label}</span><span className="font-semibold">{g.actual} of {g.target}{g.met ? " ✓" : ""}</span></div>
                      <Progress value={Math.min(100, (g.actual / g.target) * 100)} color={g.met ? "grove" : "gray"} size="sm" aria-label={`${g.label}: ${g.actual} of ${g.target}`} />
                    </div>
                  ))}
                </div>
              )}
            </li>
          ))}
        </ul>
      </section>
    </div>
  );
}
