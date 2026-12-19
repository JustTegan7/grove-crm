import "server-only";
import { and, eq, inArray, isNull } from "drizzle-orm";
import { uuidv7 } from "uuidv7";
import { activities, contacts, tasks } from "@grove/db";
import type { ContactState, EffectActivity, Effects, OpenTask } from "@grove/core";
import { db } from "../db";
import type { Ctx } from "./ctx";

type ContactRow = typeof contacts.$inferSelect;

export function toState(c: ContactRow): ContactState {
  return {
    id: c.id,
    ownerId: c.ownerId,
    stageId: c.stageId,
    cadenceActive: c.cadenceActive,
    cadenceDone: c.cadenceDone,
    cadenceStartedOn: c.cadenceStartedOn,
    checkinFrequencyDays: c.checkinFrequencyDays,
  };
}

/**
 * Open tasks the sales engine manages. Tasks given to a set person (workflow work such as a website build) are left
 * out, so a stage change, a reply or Do Not Contact never cancels or reassigns them.
 */
export async function openTasksFor(ctx: Ctx, contactId: string): Promise<OpenTask[]> {
  const rows = await db()
    .select({ id: tasks.id, kind: tasks.kind, cadenceStepId: tasks.cadenceStepId, dueDate: tasks.dueDate })
    .from(tasks)
    .where(and(eq(tasks.workspaceId, ctx.workspace.id), eq(tasks.contactId, contactId), isNull(tasks.doneAt), isNull(tasks.deletedAt), eq(tasks.followsOwner, true)));
  return rows;
}

type ActivityInsert = typeof activities.$inferInsert & { id: string };

/**
 * One activity row with tracking fields filled in. Origin comes from the activity, else from ctx:
 * automated contexts record no actor, so Grove's own work never counts as a person's.
 */
export function activityRow(ctx: Ctx, contactId: string | null, a: EffectActivity): ActivityInsert {
  const origin = a.origin ?? (ctx.automated ? "automated" : "human");
  return {
    id: uuidv7(),
    workspaceId: ctx.workspace.id,
    contactId,
    type: a.type,
    body: a.body,
    actorId: origin === "automated" ? null : ctx.userId,
    action: a.action ?? null,
    origin,
    taskId: a.taskId ?? null,
    dedupeKey: a.dedupeKey ?? null,
    onTimeline: a.onTimeline ?? true,
  };
}

export interface Applied {
  /** The contact's updated_at after this write, used to check undo is still safe. */
  at: Date;
  createdTaskIds: string[];
  activityIds: string[];
}

/** Writes engine effects in one batch (Neon runs a batch as a single transaction). */
type BatchItem = Parameters<ReturnType<typeof db>["batch"]>[0][number];

/** `extra` runs first; `after` runs last, for writes that point at the tasks created here. */
export async function applyEffects(ctx: Ctx, contactId: string, fx: Effects, extra: BatchItem[] = [], after: BatchItem[] = []): Promise<Applied> {
  const d = db();
  const now = new Date();
  const queries: unknown[] = [...extra];
  const newTasks = fx.createTasks.map((t) => ({ ...t, id: t.id ?? uuidv7(), workspaceId: ctx.workspace.id, contactId, createdBy: ctx.userId }));
  const newActivities = [
    ...fx.activities.map((a) => activityRow(ctx, contactId, a)),
    // Tasks the engine schedules are Grove's doing, not the person's. Report-only, so the timeline is unchanged.
    ...newTasks.map((t) => activityRow(ctx, contactId, { type: "system", action: "task.created", origin: "automated", body: `Task created: ${t.title}`, taskId: t.id, onTimeline: false })),
  ];

  if (fx.cancelTaskIds.length) {
    queries.push(
      d
        .update(tasks)
        .set({ deletedAt: now })
        .where(and(eq(tasks.workspaceId, ctx.workspace.id), inArray(tasks.id, fx.cancelTaskIds))),
    );
  }
  if (newTasks.length) queries.push(d.insert(tasks).values(newTasks));
  const patch: Partial<typeof contacts.$inferInsert> = { ...fx.contactPatch, lastActivityAt: now, updatedAt: now };
  if (fx.contactPatch.stageId) patch.stageChangedAt = now;
  queries.push(d.update(contacts).set(patch).where(and(eq(contacts.id, contactId), eq(contacts.workspaceId, ctx.workspace.id))));
  // A repeated event (same dedupe key) is skipped instead of failing the whole batch.
  if (newActivities.length) queries.push(d.insert(activities).values(newActivities).onConflictDoNothing());
  queries.push(...after);
  // drizzle's batch wants a non-empty tuple
  await d.batch(queries as unknown as Parameters<typeof d.batch>[0]);
  return { at: now, createdTaskIds: newTasks.map((t) => t.id), activityIds: newActivities.map((a) => a.id) };
}
