import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { changeLabel, commitmentWeek, defaultCommitmentDue, rangeLabel } from "@grove/core";
import { canSeeAll, getCtx } from "../../../../lib/services/ctx";
import { getReview } from "../../../../lib/services/reviews";
import { Commitments, FinishReview, MeetingNotes, MemberNote } from "../../../../components/app/ReviewEditor";
import { STATUS_PILL } from "../../../../components/app/reviewStatus";

export const metadata: Metadata = { title: "Meeting review" };

const short = (d: string) => new Date(`${d}T12:00:00Z`).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });

function Section({ n, title, children, hint }: { n: number; title: string; hint?: string; children: React.ReactNode }) {
  return (
    <section className="card space-y-3 p-5" aria-labelledby={`s${n}`}>
      <div>
        <h2 id={`s${n}`} className="font-bold"><span className="mr-2 text-muted">{n}</span>{title}</h2>
        {hint && <p className="text-sm text-muted">{hint}</p>}
      </div>
      {children}
    </section>
  );
}

export default async function ReviewPage({ params }: { params: Promise<{ id: string }> }) {
  const ctx = await getCtx();
  if (!canSeeAll(ctx)) notFound();
  const { id } = await params;
  let data;
  try {
    data = await getReview(ctx, id);
  } catch {
    notFound();
  }
  const { review, report, clientWork, members, commitments, previous, canEdit } = data;
  const week = review.week;
  const t = report.team;
  const name = (uid: string) => members.find((m) => m.id === uid)?.name ?? "Former teammate";
  const memberOpts = members.map((m) => ({ id: m.id, name: m.name }));
  const next = commitmentWeek(week);
  const done = review.status === "completed";

  return (
    <div className="space-y-6">
      <div>
        <Link href="/reviews" className="text-sm font-semibold underline">All meeting reviews</Link>
        <h1 className="mt-2 text-3xl font-bold">Team meeting: {rangeLabel(week)}</h1>
        <p className="mt-1 text-sm text-muted">
          {done
            ? `Finished${review.completedAt ? ` ${review.completedAt.toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: ctx.workspace.timezone })}` : ""}${review.completedBy ? ` by ${name(review.completedBy)}` : ""}. Numbers are as they stood then.`
            : "Draft. Numbers are live until you finish the review."}
        </p>
      </div>

      <Section n={1} title="Team summary" hint={`Compared with ${rangeLabel(report.previousRange)}.`}>
        <dl className="grid grid-cols-2 gap-3 text-center md:grid-cols-4">
          <div><dt className="text-xs text-muted">Activities</dt><dd className="text-2xl font-bold">{t.activities}</dd><dd className="text-xs text-muted">{changeLabel(t.activities, t.previous.activities)} vs last</dd></div>
          <div><dt className="text-xs text-muted">Tasks completed</dt><dd className="text-2xl font-bold">{t.tasksCompleted}</dd><dd className="text-xs text-muted">{changeLabel(t.tasksCompleted, t.previous.tasksCompleted)} vs last</dd></div>
          <div><dt className="text-xs text-muted">Open tasks</dt><dd className="text-2xl font-bold">{t.open}</dd></div>
          <div><dt className="text-xs text-muted">Overdue</dt><dd className="text-2xl font-bold">{t.overdue}</dd></div>
        </dl>
        <p className="text-xs text-muted">People {t.origin.human}, automatic {t.origin.automated}{t.origin.untracked ? `, before tracking ${t.origin.untracked}` : ""}. <Link className="underline" href={`/performance?from=${week.from}&to=${week.to}`}>Full report for this week</Link></p>
      </Section>

      {previous && (
        <Section n={2} title="Last week's commitments" hint="What people said they would do, and how it went.">
          {previous.commitments.length === 0 ? (
            <p className="text-sm text-muted">None were made.</p>
          ) : (
            <ul className="space-y-1.5 text-sm">
              {previous.commitments.map((c) => (
                <li key={c.id} className="flex flex-wrap items-center gap-2">
                  <span className={`pill ${STATUS_PILL[c.status].cls}`}>{STATUS_PILL[c.status].label}</span>
                  <span className="font-semibold">{name(c.userId)}</span>
                  <span>{c.text}</span>
                </li>
              ))}
            </ul>
          )}
        </Section>
      )}

      <Section n={previous ? 3 : 2} title="Each person">
        <ul className="grid gap-4 md:grid-cols-2">
          {report.members.map((m) => (
            <li key={m.id} className="space-y-3 rounded-[var(--radius-sm)] border border-line p-4">
              <div className="flex items-baseline justify-between">
                <h3 className="font-bold">{m.name}</h3>
                <Link className="text-sm underline" href={`/performance/${encodeURIComponent(m.id)}?from=${week.from}&to=${week.to}`}>Details</Link>
              </div>
              <p className="text-sm">
                {m.activities} activities ({changeLabel(m.activities, m.previous.activities)}), {m.tasksCompleted} tasks done, {m.open} open, <span className={m.overdue ? "font-semibold text-red-600 dark:text-red-400" : ""}>{m.overdue} overdue</span>
              </p>
              {m.goals.length > 0 && (
                <p className="text-sm text-muted">Goals: {m.goals.map((g) => `${g.label} ${g.actual} of ${g.target}${g.met ? " ✓" : ""}`).join(", ")}</p>
              )}
              <MemberNote reviewId={review.id} member={{ id: m.id, name: m.name }} initial={review.memberNotes[m.id] ?? ""} canEdit={canEdit} />
            </li>
          ))}
        </ul>
      </Section>

      <Section n={previous ? 4 : 3} title="Outstanding client work" hint={done ? "Open client tasks when the review was finished." : "Open tasks on clients, oldest due first."}>
        {clientWork.length === 0 ? (
          <p className="text-sm text-muted">Nothing open for clients.</p>
        ) : (
          <ul className="space-y-1.5 text-sm">
            {clientWork.map((w) => (
              <li key={w.taskId} className="flex flex-wrap items-baseline gap-x-2">
                <span className={`pill ${w.dueDate < ctx.today ? STATUS_PILL.overdue.cls : "bg-surface-2"}`}>{short(w.dueDate)}</span>
                <Link className="font-semibold underline" href={`/businesses/${w.contactId}`}>{w.contactName}</Link>
                <span>{w.title}</span>
                <span className="text-muted">{name(w.ownerId)}</span>
              </li>
            ))}
          </ul>
        )}
      </Section>

      <Section n={previous ? 5 : 4} title="Blockers and meeting notes">
        <MeetingNotes reviewId={review.id} blockers={review.blockers} notes={review.notes} canEdit={canEdit} />
      </Section>

      <Section n={previous ? 6 : 5} title={`Commitments for ${rangeLabel(next)}`} hint={canEdit ? "Each one becomes a task for that person, due on the day you pick." : undefined}>
        <Commitments reviewId={review.id} members={memberOpts} commitments={commitments} defaultDue={defaultCommitmentDue(week, ctx.today)} today={ctx.today} canEdit={canEdit} />
      </Section>

      {canEdit && <FinishReview reviewId={review.id} />}
    </div>
  );
}
