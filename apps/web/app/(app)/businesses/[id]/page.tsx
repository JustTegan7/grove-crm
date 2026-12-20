import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { getCtx } from "../../../../lib/services/ctx";
import { getContact, NotFoundError } from "../../../../lib/services/contacts";
import { loadMembers, loadStages, loadSteps } from "../../../../lib/services/workspace";
import { ProfileActions, ProfileForm, LogBox } from "../../../../components/app/Profile";
import { ContactAutoEmailSwitch } from "../../../../components/app/AutoEmail";
import { SendEmailButton } from "../../../../components/app/SendEmail";
import { canSendEmail, emailOptionsFor, workspaceAutoEmail } from "../../../../lib/services/autoEmail";
import { listMessageTemplates } from "../../../../lib/services/messages";
import { listRepliesFor } from "../../../../lib/services/replies";
import { TaskRow } from "../../../../components/app/TaskRow";
import { ChannelIcon } from "../../../../components/app/Icons";
import { FilesBox } from "../../../../components/app/FilesBox";
import { listFiles } from "../../../../lib/services/files";
import { addDays, journey } from "@grove/core";
import { JourneyBar } from "../../../../components/app/JourneyBar";
import { getRunView } from "../../../../lib/services/workflows";
import { WorkflowPanel } from "../../../../components/app/WorkflowPanel";

export const metadata: Metadata = { title: "Business" };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export default async function BusinessPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!UUID.test(id)) notFound();
  const ctx = await getCtx();
  let data;
  try {
    data = await getContact(ctx, id);
  } catch (e) {
    if (e instanceof NotFoundError) notFound();
    throw e;
  }
  const { contact: c, openTasks, history } = data;
  const [stages, steps, members, files, autoOn, replies, canSend, templates] = await Promise.all([loadStages(ctx.workspace.id), loadSteps(ctx.workspace.id), loadMembers(ctx.workspace.id), listFiles(ctx, c.id), workspaceAutoEmail(ctx), listRepliesFor(ctx, c.id), canSendEmail(ctx), listMessageTemplates(ctx)]);
  const emailOptions = canSend && c.email ? await emailOptionsFor(ctx, c, templates) : [];
  const workflow = await getRunView(ctx, c.id);
  const urlSteps = new Map((workflow.run?.phases.flatMap((p) => p.steps) ?? []).filter((s) => s.taskId && s.requiresUrl).map((s) => [s.taskId!, s.requiresUrl]));
  const stage = stages.find((s) => s.id === c.stageId);
  const nextStepId = openTasks.find((t) => t.kind === "followup")?.cadenceStepId;
  const owner = members.find((m) => m.id === c.ownerId);
  const run = workflow.run;
  const marks = journey({ stageGroup: stage?.group ?? "active", stageLabel: stage?.label ?? "", run: run ? { status: run.status, phases: run.phases } : null });
  const allSteps = run?.phases.flatMap((p) => p.steps) ?? [];
  const stepsCounted = allSteps.filter((x) => x.status !== "skipped");
  const stepsDone = stepsCounted.filter((x) => x.status === "done").length;
  const next = openTasks.find((t) => !t.blockedReason);
  const nextOwner = next ? members.find((m) => m.id === next.ownerId) : undefined;
  const blocked = openTasks.filter((t) => t.blockedReason);
  const addOnLabels = run?.addOnLabels ?? workflow.addOns.filter((a) => c.addOns.includes(a.key)).map((a) => a.label);
  const dateLabel = (d: string) => new Date(d + "T12:00:00Z").toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });

  return (
    <div className="space-y-6">
      <Link href="/businesses" className="text-sm text-muted hover:text-fg">← Businesses</Link>

      <header className="card space-y-4 p-5">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <h1 className="text-3xl font-bold">{c.name}</h1>
            {stage && (
              <span className="pill bg-surface-2">
                <span className="h-2 w-2 rounded-full" style={{ background: stage.color }} />
                {stage.label}
              </span>
            )}
            {c.tier && <span className="pill bg-accent text-accent-fg">{c.tier}</span>}
            {addOnLabels.map((a) => <span key={a} className="pill bg-surface-2 text-muted">+ {a}</span>)}
            <span className="ml-auto">
              <ContactAutoEmailSwitch id={c.id} on={c.autoEmail} workspaceOn={autoOn ?? false} hasEmail={Boolean(c.email?.trim())} />
            </span>
          </div>
          <p className="mt-1 text-sm text-muted">
            {owner && <>Owner <span className="font-semibold text-fg">{owner.name}</span>{c.niche || c.source ? " · " : ""}</>}
            {[c.niche, c.source && `Found via ${c.source}`].filter(Boolean).join(" · ")}
          </p>
        </div>
        <JourneyBar marks={marks} parked={stage?.group === "parked" ? stage.label : undefined} />
        <div className="grid gap-2 text-sm sm:grid-cols-2">
          <p>
            <span className="block text-xs font-bold uppercase tracking-wider text-muted">Next</span>
            {next ? (
              <>
                <span className="font-semibold">{next.title}</span>
                <span className="text-muted"> · {dateLabel(next.dueDate)}{nextOwner ? ` · ${nextOwner.name}` : ""}</span>
              </>
            ) : (
              <span className="text-muted">Nothing scheduled</span>
            )}
          </p>
          <p>
            <span className="block text-xs font-bold uppercase tracking-wider text-muted">Blockers</span>
            {blocked.length ? (
              blocked.map((t) => (
                <span key={t.id} className="block text-overdue">
                  {t.title}: {t.blockedReason}
                </span>
              ))
            ) : (
              <span className="text-muted">None</span>
            )}
          </p>
        </div>
        <ProfileActions
          contact={{ ...c, cadenceActive: c.cadenceActive }}
          stages={stages.map((s) => ({ id: s.id, label: s.label }))}
          members={members.map((m) => ({ id: m.id, name: m.name, color: m.color, role: m.role }))}
          today={ctx.today}
          canDelete={ctx.role !== "salesperson"}
        />
        {canSend && c.email && (
          <div>
            <SendEmailButton id={c.id} business={c.name} to={c.email} options={emailOptions} footer={ctx.workspace.emailFooter} company={ctx.workspace.name} />
          </div>
        )}
      </header>

      <div className="grid gap-6 lg:grid-cols-[1fr_340px]">
        <div className="order-2 lg:order-1">
          <ProfileForm contact={c} isClient={stage?.checkinDays != null} addOnOptions={workflow.addOns} />
        </div>

        <div className="order-1 space-y-6 lg:order-2">
          {replies.length > 0 && (
            <section id="replies" className="card p-5" aria-labelledby="h-replies">
              <h2 id="h-replies" className="mb-3 font-bold">Emails from them</h2>
              <ul className="space-y-3">
                {replies.map((r, i) => (
                  <li key={r.id}>
                    <details open={i === 0 || !r.seenAt} className="rounded-[var(--radius-sm)] border border-line p-3">
                      <summary className="cursor-pointer text-sm">
                        <span className="font-semibold">{r.subject ?? "No subject"}</span>
                        {!r.seenAt && <span className="pill ml-2 bg-surface-2 text-xs">New</span>}
                        <span className="block text-xs text-muted">
                          {r.fromEmail} · {r.receivedAt.toLocaleString("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit", timeZone: ctx.workspace.timezone })}
                        </span>
                      </summary>
                      <p className="mt-2 whitespace-pre-line break-words text-sm">{r.body || "(No text)"}</p>
                    </details>
                  </li>
                ))}
              </ul>
            </section>
          )}
          <section className="card p-5" aria-labelledby="h-next">
            <h2 id="h-next" className="mb-3 font-bold">Tasks</h2>
            {openTasks.length ? (
              <ul className="space-y-2">
                {openTasks.map((t) => (
                  <TaskRow
                    key={t.id}
                    showBusiness={false}
                    today={ctx.today}
                    task={{ id: t.id, kind: t.kind, channel: t.channel, title: t.title, note: t.note, dueDate: t.dueDate, done: false, contactId: c.id, contactName: c.name, contactPhone: c.phone, owner: members.find((m) => m.id === t.ownerId), blockedReason: t.blockedReason, workflow: Boolean(t.workflowRunId), needsUrl: urlSteps.get(t.id) ?? null }}
                  />
                ))}
              </ul>
            ) : (
              <p className="text-sm text-muted">Nothing scheduled.</p>
            )}
          </section>

          <section className="card space-y-4 p-5" aria-labelledby="h-activity">
            <h2 id="h-activity" className="font-bold">Communication and activity</h2>
            <LogBox contactId={c.id} />
            <ol className="space-y-3 border-l border-line pl-4">
              {history.map((a) => {
                const who = members.find((m) => m.id === a.actorId)?.name ?? (a.origin === "automated" ? "Automatic" : undefined);
                return (
                  <li key={a.id} className="text-sm">
                    <p>
                      <span className="pill mr-1 bg-surface-2 capitalize text-muted">{a.type}</span>
                      {a.body}
                    </p>
                    <p className="mt-0.5 text-xs text-muted">
                      {who ? `${who} · ` : ""}
                      {a.createdAt.toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: ctx.workspace.timezone })}
                    </p>
                  </li>
                );
              })}
              {history.length === 0 && <li className="text-sm text-muted">No activity yet.</li>}
            </ol>
          </section>
        </div>
      </div>

      <div className="space-y-3">
        <details className="group" open={!run}>
          <summary className="card flex cursor-pointer items-center justify-between gap-3 p-4 font-bold">
            <span>Fulfillment checklist</span>
            <span className="text-sm font-normal text-muted">
              {run ? `${stepsDone} of ${stepsCounted.length} steps done${run.packageLabel ? ` · ${run.packageLabel}` : ""}` : workflow.available ? "Not started" : "No workflow"}
            </span>
          </summary>
          <div className="mt-3">
            <WorkflowPanel
              contactId={c.id}
              run={workflow.run}
              available={workflow.available}
              members={members.map((m) => ({ id: m.id, name: m.name }))}
              canManage={ctx.role !== "salesperson"}
              canAssign={ctx.role !== "salesperson"}
            />
          </div>
        </details>
        {c.cadenceActive && c.cadenceStartedOn && (
          <details className="group">
            <summary className="card flex cursor-pointer items-center justify-between gap-3 p-4 font-bold">
              <span>Follow-up plan</span>
              <span className="text-sm font-normal text-muted">{c.cadenceDone.length} of {steps.length} done</span>
            </summary>
            <div className="mt-3">
              <section className="card p-5" aria-labelledby="h-plan">
                <h2 id="h-plan" className="mb-3 font-bold">Follow-up plan</h2>
                <ol className="space-y-2 text-sm">
                  {steps.map((s) => {
                    const done = c.cadenceDone.includes(s.id);
                    const isNext = s.id === nextStepId;
                    return (
                      <li key={s.id} className={`flex items-center gap-3 ${done ? "text-muted line-through" : ""}`}>
                        <span className={`flex h-5 w-5 items-center justify-center rounded-full text-[10px] ${done ? "bg-primary text-primary-fg" : isNext ? "border-2 border-primary" : "border border-line"}`}>
                          {done ? "✓" : ""}
                        </span>
                        <ChannelIcon channel={s.channel} />
                        <span className="flex-1 font-semibold">Day {s.day} {s.channel}</span>
                        <span className="text-xs text-muted">
                          {new Date(addDays(c.cadenceStartedOn!, s.day - 1) + "T12:00:00Z").toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" })}
                        </span>
                      </li>
                    );
                  })}
                </ol>
              </section>
            </div>
          </details>
        )}
        <details className="group">
          <summary className="card flex cursor-pointer items-center justify-between gap-3 p-4 font-bold">
            <span>Files</span>
            <span className="text-sm font-normal text-muted">{files.length}</span>
          </summary>
          <div className="mt-3">
            <FilesBox
              contactId={c.id}
              files={files.map((f) => ({
                id: f.id,
                name: f.name,
                contentType: f.contentType,
                size: f.size,
                date: f.createdAt.toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: ctx.workspace.timezone }),
              }))}
            />
          </div>
        </details>
      </div>
    </div>
  );
}
