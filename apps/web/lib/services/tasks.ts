import "server-only";
import { and, asc, desc, eq, gte, isNotNull, isNull, lte, sql } from "drizzle-orm";
import { uuidv7 } from "uuidv7";
import { activities, cadenceSteps, contacts, tasks } from "@grove/db";
import { addDays, blockTaskInput, createReminderInput, dedupeKeys, idInput, onComplete, onStageChange, reassignTaskInput, snoozeDate, stepUrlInput, updateTaskInput } from "@grove/core";
import { z } from "zod";
import { db } from "../db";
import { canSeeAll, type Ctx } from "./ctx";
import { prepareStepDone } from "./workflows";
import { loadMembers } from "./workspace";
import { activityRow, applyEffects, openTasksFor, toState } from "./effects";
import { loadStages, loadSteps } from "./workspace";
import { makeUndo, undoForEffects } from "./undo";

const taskCols = {
  id: tasks.id,
  kind: tasks.kind,
  channel: tasks.channel,
  title: tasks.title,
  note: tasks.note,
  dueDate: tasks.dueDate,
  doneAt: tasks.doneAt,
  ownerId: tasks.ownerId,
  completedBy: tasks.completedBy,
  blockedReason: tasks.blockedReason,
  workflowStepKey: tasks.workflowStepKey,
  commitment: sql<boolean>`exists(select 1 from meeting_commitments mc where mc.task_id = ${tasks.id} and mc.deleted_at is null)`,
  // "demo" or "live" when finishing this workflow step needs a link.
  needsUrl: sql<"demo" | "live" | null>`(select s->>'requiresUrl' from workflow_runs r, jsonb_array_elements(r.definition->'steps') s where r.id = ${tasks.workflowRunId} and s->>'key' = ${tasks.workflowStepKey} limit 1)`,
  contactId: tasks.contactId,
  contactName: contacts.name,
  contactPhone: contacts.phone,
  contactPerson: contacts.contactName,
  contactEmail: contacts.email,
  stepDay: cadenceSteps.day,
};
export type TaskRow = {
  id: string;
  kind: "followup" | "decide" | "manual" | "client" | "resurface";
  channel: "email" | "call" | "text" | null;
  title: string;
  note: string | null;
  dueDate: string;
  doneAt: Date | null;
  ownerId: string;
  /** Who pressed Done. Null when Grove completed it, or for tasks finished before this was tracked. */
  completedBy: string | null;
  blockedReason: string | null;
  workflowStepKey: string | null;
  /** Created from a meeting commitment. */
  commitment: boolean;
  needsUrl: "demo" | "live" | null;
  contactId: string | null;
  contactName: string | null;
  contactPhone: string | null;
  contactPerson: string | null;
  contactEmail: string | null;
  stepDay: number | null;
};

function baseOpen(ctx: Ctx, mine: boolean) {
  const c = [eq(tasks.workspaceId, ctx.workspace.id), isNull(tasks.doneAt), isNull(tasks.deletedAt)];
  // Someone who cannot see the whole workspace only ever gets their own tasks, whatever was asked for.
  if (mine || !canSeeAll(ctx)) c.push(eq(tasks.ownerId, ctx.userId));
  return c;
}

/** Open tasks due on or before `until`. */
export async function listOpenTasks(ctx: Ctx, opts: { mine: boolean; until?: string; ownerId?: string }): Promise<TaskRow[]> {
  const conds = baseOpen(ctx, opts.mine);
  if (opts.ownerId) conds.push(eq(tasks.ownerId, opts.ownerId));
  if (opts.until) conds.push(lte(tasks.dueDate, opts.until));
  return db()
    .select(taskCols)
    .from(tasks)
    .leftJoin(contacts, eq(contacts.id, tasks.contactId))
    .leftJoin(cadenceSteps, eq(cadenceSteps.id, tasks.cadenceStepId))
    .where(and(...conds, sql`(${contacts.id} is null or ${contacts.deletedAt} is null)`))
    .orderBy(asc(tasks.dueDate), asc(tasks.createdAt))
    .limit(500);
}

export async function listRecentlyDone(ctx: Ctx, opts: { ownerId?: string }): Promise<TaskRow[]> {
  const conds = [eq(tasks.workspaceId, ctx.workspace.id), isNotNull(tasks.doneAt), isNull(tasks.deletedAt), gte(tasks.dueDate, addDays(ctx.today, -14))];
  if (!canSeeAll(ctx)) conds.push(eq(tasks.ownerId, ctx.userId));
  if (opts.ownerId) conds.push(eq(tasks.ownerId, opts.ownerId));
  return db()
    .select(taskCols)
    .from(tasks)
    .leftJoin(contacts, eq(contacts.id, tasks.contactId))
    .leftJoin(cadenceSteps, eq(cadenceSteps.id, tasks.cadenceStepId))
    .where(and(...conds))
    .orderBy(desc(tasks.doneAt))
    .limit(30);
}

export async function myDueCount(ctx: Ctx) {
  const [r] = await db()
    .select({ n: sql<number>`count(*)::int` })
    .from(tasks)
    .where(and(...baseOpen(ctx, true), lte(tasks.dueDate, ctx.today)));
  return r?.n ?? 0;
}

async function getTask(ctx: Ctx, id: string) {
  const [t] = await db()
    .select()
    .from(tasks)
    .where(and(eq(tasks.id, id), eq(tasks.workspaceId, ctx.workspace.id), isNull(tasks.deletedAt), canSeeAll(ctx) ? undefined : eq(tasks.ownerId, ctx.userId)));
  if (!t) throw new Error("That task was not found.");
  return t;
}

/**
 * Marks a task done for the person who pressed Done, if nobody beat them to it. One conditional update, so a
 * retry, a double tap or two devices at once complete it once. Returns false when it was already done.
 */
async function claimDone(ctx: Ctx, id: string) {
  const rows = await db()
    .update(tasks)
    .set({ doneAt: new Date(), completedBy: ctx.automated ? null : ctx.userId })
    .where(and(eq(tasks.id, id), eq(tasks.workspaceId, ctx.workspace.id), isNull(tasks.doneAt), isNull(tasks.deletedAt)))
    .returning({ id: tasks.id });
  return rows.length > 0;
}

/** Puts a claimed task back if the rest of the write failed, so it can be tried again. */
async function releaseDone(ctx: Ctx, id: string) {
  await db().update(tasks).set({ doneAt: null, completedBy: null }).where(and(eq(tasks.id, id), eq(tasks.workspaceId, ctx.workspace.id)));
}

const completedEvent = (t: { id: string; title: string }) => ({
  type: "system" as const,
  action: "task.completed",
  body: `Completed: ${t.title}`,
  taskId: t.id,
  dedupeKey: dedupeKeys.taskCompleted(t.id),
});

const completeInput = idInput.extend({ url: z.string().max(2000).optional() });

export async function completeTask(ctx: Ctx, raw: unknown) {
  const { id, url: rawUrl } = completeInput.parse(raw);
  const url = rawUrl?.trim() ? stepUrlInput.parse(rawUrl) : undefined;
  const t = await getTask(ctx, id);
  if (t.doneAt) return { message: "Already done." };
  // Workflow steps are checked (a missing link, for one) before anything is written.
  const wfContact = t.workflowRunId && t.contactId ? (await db().select().from(contacts).where(and(eq(contacts.id, t.contactId), eq(contacts.workspaceId, ctx.workspace.id))))[0] : undefined;
  const wf = wfContact ? await prepareStepDone(ctx, t, wfContact, url) : null;
  if (!(await claimDone(ctx, id))) return { message: "Already done." };

  try {
    if (!t.contactId) {
      // No business, so no timeline. The event is for reports only.
      const row = activityRow(ctx, null, { ...completedEvent(t), onTimeline: false });
      await db().insert(activities).values(row).onConflictDoNothing();
      return { message: "Done.", undo: makeUndo(ctx, { reopenTaskId: id, activityIds: [row.id] }) };
    }
    const [c] = await db().select().from(contacts).where(and(eq(contacts.id, t.contactId), eq(contacts.workspaceId, ctx.workspace.id)));
    const [stages, steps, stepRow] = await Promise.all([
      loadStages(ctx.workspace.id),
      loadSteps(ctx.workspace.id),
      // The step's day, even if a manager has since removed it from the cadence.
      t.cadenceStepId
        ? db().select({ day: cadenceSteps.day }).from(cadenceSteps).where(and(eq(cadenceSteps.id, t.cadenceStepId), eq(cadenceSteps.workspaceId, ctx.workspace.id)))
        : Promise.resolve([]),
    ]);
    const fx = onComplete({
      task: { id: t.id, kind: t.kind, cadenceStepId: t.cadenceStepId, dueDate: t.dueDate, stepDay: stepRow[0]?.day ?? null },
      contact: toState(c),
      stages,
      steps,
      today: ctx.today,
    });
    fx.activities.unshift(completedEvent(t));
    if (wf) {
      fx.createTasks.push(...wf.adv.createTasks);
      fx.activities.push(...wf.adv.activities);
      fx.message = wf.message;
    }
    const applied = await applyEffects(ctx, c.id, fx, wf?.extra ?? [], wf?.adv.after ?? []);
    return { message: fx.message, undo: undoForEffects(ctx, c, applied, fx.cancelTaskIds, { reopenTaskId: id, ...(wf ? { workflow: wf.undo } : {}) }) };
  } catch (e) {
    await releaseDone(ctx, id);
    throw e;
  }
}

/** Mark a task blocked with a reason, or clear it with an empty reason. It stays open and on the list. */
export async function setTaskBlocked(ctx: Ctx, raw: unknown) {
  const { id, reason } = blockTaskInput.parse(raw);
  const t = await getTask(ctx, id);
  if (t.doneAt) throw new Error("That task is already done.");
  await db().update(tasks).set({ blockedReason: reason || null }).where(and(eq(tasks.id, t.id), eq(tasks.workspaceId, ctx.workspace.id)));
  return { message: reason ? "Marked blocked." : "No longer blocked." };
}

/**
 * Give one task to someone else. Owners and managers can move any task; others can hand off their own. A task moved
 * by hand stops following the business owner, so a later owner change leaves it with the person chosen here.
 */
export async function reassignTask(ctx: Ctx, raw: unknown) {
  const { id, ownerId } = reassignTaskInput.parse(raw);
  const t = await getTask(ctx, id);
  if (ctx.role === "salesperson" && t.ownerId !== ctx.userId) throw new Error("You can only hand off your own tasks.");
  if (t.doneAt) throw new Error("That task is already done.");
  const member = (await loadMembers(ctx.workspace.id)).find((m) => m.id === ownerId);
  if (!member) throw new Error("That person is not on this team.");
  if (ownerId === t.ownerId) return { message: "Already theirs." };
  const ev = activityRow(ctx, t.contactId, { type: "system", action: "task.reassigned", body: `Task moved to ${member.name}: ${t.title}`, taskId: t.id, onTimeline: false });
  await db().batch([
    db().update(tasks).set({ ownerId, followsOwner: false }).where(and(eq(tasks.id, t.id), eq(tasks.workspaceId, ctx.workspace.id))),
    db().insert(activities).values(ev),
  ]);
  return { message: `Given to ${member.name}.`, undo: makeUndo(ctx, { taskOwners: [{ id: t.id, ownerId: t.ownerId, followsOwner: t.followsOwner }], activityIds: [ev.id] }) };
}

export async function snoozeTask(ctx: Ctx, raw: unknown) {
  const { id } = idInput.parse(raw);
  const t = await getTask(ctx, id);
  await db().update(tasks).set({ dueDate: snoozeDate(ctx.today) }).where(and(eq(tasks.id, id), eq(tasks.workspaceId, ctx.workspace.id)));
  return { message: "Moved to tomorrow.", undo: makeUndo(ctx, { taskDue: { id, dueDate: t.dueDate } }) };
}

export async function createReminder(ctx: Ctx, raw: unknown) {
  const input = createReminderInput.parse(raw);
  if (input.dueDate < ctx.today) throw new Error("Pick today or a later day.");
  let ownerId = ctx.userId;
  if (input.contactId) {
    const [c] = await db()
      .select({ id: contacts.id })
      .from(contacts)
      .where(and(eq(contacts.id, input.contactId), eq(contacts.workspaceId, ctx.workspace.id), isNull(contacts.deletedAt), canSeeAll(ctx) ? undefined : eq(contacts.ownerId, ctx.userId)));
    if (!c) throw new Error("That business was not found.");
    ownerId = ctx.userId;
  }
  const taskId = uuidv7();
  await db().batch([
    db().insert(tasks).values({
      id: taskId,
      workspaceId: ctx.workspace.id,
      contactId: input.contactId ?? null,
      kind: "manual",
      title: input.title,
      note: input.note,
      dueDate: input.dueDate,
      ownerId,
      createdBy: ctx.userId,
    }),
    db()
      .insert(activities)
      .values(activityRow(ctx, input.contactId ?? null, { type: "system", action: "task.created", body: `Task created: ${input.title}`, taskId, onTimeline: false })),
  ]);
  return { message: "Reminder set." };
}

const decideInput = z.object({ id: z.string().uuid(), choice: z.enum(["recycle", "dnc"]) });

/** The two buttons on a decide task. Targets are found by stage behavior, not by name. */
export async function decide(ctx: Ctx, raw: unknown) {
  const { id, choice } = decideInput.parse(raw);
  const t = await getTask(ctx, id);
  if (!t.contactId) throw new Error("This task has no business.");
  const [c] = await db().select().from(contacts).where(and(eq(contacts.id, t.contactId), eq(contacts.workspaceId, ctx.workspace.id)));
  const [stages, steps, openTasks] = await Promise.all([loadStages(ctx.workspace.id), loadSteps(ctx.workspace.id), openTasksFor(ctx, c.id)]);
  const parked = stages.filter((s) => s.group === "parked");
  const to = choice === "recycle" ? parked.find((s) => s.resurfaceDays != null) : parked.find((s) => s.clearsTasks && s.resurfaceDays == null);
  const from = stages.find((s) => s.id === c.stageId);
  if (!to || !from) throw new Error("This workspace has no stage for that.");
  const fx = onStageChange({ contact: toState(c), from, to, openTasks, steps, today: ctx.today });
  if (!(await claimDone(ctx, id))) return { message: "Already done." };
  try {
    const cancelled = fx.cancelTaskIds.filter((x) => x !== id);
    fx.activities.unshift(completedEvent(t));
    const applied = await applyEffects(ctx, c.id, { ...fx, cancelTaskIds: cancelled });
    return { message: fx.message, undo: undoForEffects(ctx, c, applied, cancelled, { reopenTaskId: id }) };
  } catch (e) {
    await releaseDone(ctx, id);
    throw e;
  }
}

/** Change a task's day and note. Only reminders you set yourself can be renamed. */
export async function updateTask(ctx: Ctx, raw: unknown) {
  const input = updateTaskInput.parse(raw);
  const t = await getTask(ctx, input.id);
  if (t.doneAt) throw new Error("That task is already done.");
  if (input.dueDate < ctx.today) throw new Error("Pick today or a later day.");
  const title = t.kind === "manual" && input.title ? input.title : t.title;
  await db()
    .update(tasks)
    .set({ dueDate: input.dueDate, note: input.note, title })
    .where(and(eq(tasks.id, t.id), eq(tasks.workspaceId, ctx.workspace.id)));
  return { message: "Task updated.", undo: makeUndo(ctx, { taskEdit: { id: t.id, title: t.title, note: t.note, dueDate: t.dueDate } }) };
}

/** Delete a reminder you set. Follow-ups, check-ins and decide tasks come from the cadence and cannot be deleted. */
export async function deleteTask(ctx: Ctx, raw: unknown) {
  const { id } = idInput.parse(raw);
  const t = await getTask(ctx, id);
  if (t.kind !== "manual") throw new Error("Only reminders can be deleted. Snooze or move the business instead.");
  if (t.workflowRunId) throw new Error("This is a workflow step. Finish it, or stop the workflow on the business page.");
  await db().update(tasks).set({ deletedAt: new Date() }).where(and(eq(tasks.id, id), eq(tasks.workspaceId, ctx.workspace.id)));
  return { message: "Reminder deleted.", undo: makeUndo(ctx, { restoreTaskIds: [id] }) };
}
