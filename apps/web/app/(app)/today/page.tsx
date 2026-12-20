import type { Metadata } from "next";
import Link from "next/link";
import { after } from "next/server";
import { listNewReplies, maybeCheckMyReplies } from "../../../lib/services/replies";
import { addDays, planToday, type TodayGroup } from "@grove/core";
import { canSeeAll, getCtx } from "../../../lib/services/ctx";
import { listOpenTasks } from "../../../lib/services/tasks";
import { listUnclaimed } from "../../../lib/services/contacts";
import { ClaimButton } from "../../../components/app/ClaimButton";
import { loadMembers } from "../../../lib/services/workspace";
import { listMessageTemplates } from "../../../lib/services/messages";
import { toTaskView } from "../../../lib/views";
import { TaskRow } from "../../../components/app/TaskRow";

export const metadata: Metadata = { title: "Today" };

function greeting(tz: string) {
  const h = Number(new Intl.DateTimeFormat("en-US", { hour: "numeric", hourCycle: "h23", timeZone: tz }).format(new Date()));
  return h < 12 ? "Good morning" : h < 17 ? "Good afternoon" : "Good evening";
}

/** Task groups in priority order. Unclaimed leads and replies sit above these. */
const SECTIONS: { group: Exclude<TodayGroup, "later">; label: string; hint?: string; tone: string }[] = [
  { group: "overdue", label: "Overdue", tone: "text-overdue" },
  { group: "today", label: "Due today", tone: "text-fg" },
  { group: "build", label: "Build work", hint: "Demos and client work coming due this week.", tone: "text-muted" },
  { group: "blocked", label: "Blocked", hint: "Waiting on someone or something. Unblock when it clears.", tone: "text-muted" },
  { group: "commitments", label: "Meeting commitments", hint: "Promised at the weekly meeting.", tone: "text-muted" },
];

function summary(now: number, attention: number, blocked: number) {
  const parts: string[] = [];
  if (attention) parts.push(`${attention} ${attention === 1 ? "needs" : "need"} a response`);
  if (now) parts.push(`${now} ${now === 1 ? "task" : "tasks"} to do now`);
  if (blocked) parts.push(`${blocked} blocked`);
  return parts.length ? parts.join(", ") + "." : "Nothing waiting on you.";
}

export default async function TodayPage({ searchParams }: { searchParams: Promise<{ who?: string }> }) {
  const ctx = await getCtx();
  const { who } = await searchParams;
  const everyone = canSeeAll(ctx);
  const mine = !everyone || who !== "all";
  // Look for new lead replies after the page is sent, so Today never waits on Gmail.
  after(() => maybeCheckMyReplies(ctx));
  const [open, members, templates, newReplies, unclaimed] = await Promise.all([
    listOpenTasks(ctx, { mine, until: addDays(ctx.today, 7) }),
    loadMembers(ctx.workspace.id),
    listMessageTemplates(ctx),
    listNewReplies(ctx, mine),
    listUnclaimed(ctx),
  ]);
  const source = { templates, company: ctx.workspace.name, sender: ctx.name, footer: ctx.workspace.emailFooter };
  const views = open.map((t) => toTaskView(t, members, source));
  const plan = planToday(views, ctx.today);
  const nowCount = plan.overdue.length + plan.today.length;
  const attention = unclaimed.length + newReplies.length;

  return (
    <div className="mx-auto max-w-3xl">
      <div>
        <div className="flex flex-wrap items-end justify-between gap-3">
          <div>
            <p className="text-sm text-muted">
              {new Date(ctx.today + "T12:00:00Z").toLocaleDateString("en-US", { weekday: "long", month: "long", day: "numeric", timeZone: "UTC" })}
            </p>
            <h1 className="text-3xl font-bold">
              {greeting(ctx.workspace.timezone)}, {ctx.name.split(" ")[0]}
            </h1>
            <p className="mt-1 text-sm text-muted">{summary(nowCount, attention, plan.blocked.length)}</p>
          </div>
          {everyone && <div className="flex rounded-lg bg-surface-2 p-1 text-sm font-semibold" role="group" aria-label="Whose tasks">
            <Link href="/today" className={`rounded-md px-3 py-1 ${mine ? "bg-surface shadow-sm" : "text-muted"}`} aria-current={mine ? "true" : undefined}>
              Mine
            </Link>
            <Link href="/today?who=all" className={`rounded-md px-3 py-1 ${!mine ? "bg-surface shadow-sm" : "text-muted"}`} aria-current={!mine ? "true" : undefined}>
              Everyone
            </Link>
          </div>}
        </div>

        {unclaimed.length > 0 && (
          <section className="card mt-6 border-primary p-4" aria-labelledby="h-unclaimed">
            <h2 id="h-unclaimed" className="font-bold">
              {unclaimed.length} unclaimed {unclaimed.length === 1 ? "lead" : "leads"}
            </h2>
            <p className="text-sm text-muted">Website demo requests. First to claim it owns it.</p>
            <ul className="mt-2 divide-y divide-line">
              {unclaimed.map((u) => (
                <li key={u.id} className="flex items-center justify-between gap-3 py-2">
                  <Link href={`/businesses/${u.id}`} className="min-w-0 hover:underline">
                    <span className="font-semibold">{u.name}</span>
                    {u.contactName && u.contactName !== u.name && <span className="text-muted"> · {u.contactName}</span>}
                    <span className="block truncate text-sm text-muted">
                      {u.source ?? "Website demo request"} · {u.createdAt.toLocaleString("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit", timeZone: ctx.workspace.timezone })}
                    </span>
                  </Link>
                  <ClaimButton id={u.id} name={u.name} />
                </li>
              ))}
            </ul>
          </section>
        )}

        {newReplies.length > 0 && (
          <section className="card mt-6 border-primary p-4" aria-labelledby="h-replies">
            <h2 id="h-replies" className="font-bold">
              {newReplies.length} new {newReplies.length === 1 ? "reply" : "replies"}
            </h2>
            <ul className="mt-2 divide-y divide-line">
              {newReplies.map((r) => (
                <li key={r.id}>
                  <Link href={`/businesses/${r.contactId}#replies`} className="block py-2 hover:underline">
                    <span className="font-semibold">{r.business}</span>
                    <span className="text-muted"> · {r.subject ?? "No subject"}</span>
                    <span className="block truncate text-sm text-muted">{r.body.replace(/\s+/g, " ").slice(0, 140)}</span>
                  </Link>
                </li>
              ))}
            </ul>
          </section>
        )}

        {nowCount + attention === 0 && (
          <div className="card mt-8 p-10 text-center">
            <p className="font-display text-2xl font-bold">You are all clear.</p>
            <p className="mt-2 text-sm text-muted">Nothing due today. Add a lead or enjoy the quiet.</p>
          </div>
        )}

        {SECTIONS.map(({ group, label, hint, tone }) =>
          plan[group].length > 0 ? (
            <section key={group} className="mt-8" aria-labelledby={`h-${group}`}>
              <h2 id={`h-${group}`} className={`text-sm font-bold uppercase tracking-wider ${tone}`}>
                {label} · {plan[group].length}
              </h2>
              {hint && <p className="mb-3 text-xs text-muted">{hint}</p>}
              <ul className={`space-y-2 ${hint ? "" : "mt-3"}`}>
                {plan[group].map((t) => (
                  <TaskRow key={t.id} task={t} today={ctx.today} showOwner={!mine} />
                ))}
              </ul>
            </section>
          ) : null,
        )}

        {plan.later.length > 0 && (
          <details className="mt-8">
            <summary className="cursor-pointer text-sm font-bold uppercase tracking-wider text-muted">Coming up this week · {plan.later.length}</summary>
            <ul className="mt-3 space-y-2">
              {plan.later.map((t) => (
                <TaskRow key={t.id} task={t} today={ctx.today} showOwner={!mine} />
              ))}
            </ul>
          </details>
        )}
        <p className="mt-10 px-1 text-xs text-muted">Tip: press N anywhere to add a lead.</p>
      </div>
    </div>
  );
}
