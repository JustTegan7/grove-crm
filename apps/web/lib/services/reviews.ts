import "server-only";
import { and, asc, desc, eq, inArray, isNull, sql } from "drizzle-orm";
import { uuidv7 } from "uuidv7";
import { activities, contacts, meetingCommitments, meetingReviews, pipelineStages, tasks } from "@grove/db";
import {
  addCommitmentInput,
  addDays,
  cleanMemberNotes,
  commitmentStatus,
  idInput,
  rangeLabel,
  saveReviewInput,
  startReviewInput,
  weekOf,
  type TeamReport,
} from "@grove/core";
import { db } from "../db";
import { canSeeAll, ForbiddenError, requireRole, type Ctx } from "./ctx";
import { activityRow } from "./effects";
import { getPerformance } from "./performance";
import { loadMembers } from "./workspace";

// Weekly meeting reviews. Anyone who can see the whole team's numbers can read them; owners and managers run them.

function requireView(ctx: Ctx) {
  if (!canSeeAll(ctx)) throw new ForbiddenError("Meeting reviews show the whole team, so they are for owners and managers in this workspace.");
}

export interface ClientWorkItem {
  taskId: string;
  title: string;
  dueDate: string;
  ownerId: string;
  contactId: string;
  contactName: string;
}

/** Open tasks on clients (stages in the "won" group, found by group, never by name), oldest due first. */
async function outstandingClientWork(ctx: Ctx): Promise<ClientWorkItem[]> {
  return db()
    .select({ taskId: tasks.id, title: tasks.title, dueDate: tasks.dueDate, ownerId: tasks.ownerId, contactId: contacts.id, contactName: contacts.name })
    .from(tasks)
    .innerJoin(contacts, eq(contacts.id, tasks.contactId))
    .innerJoin(pipelineStages, eq(pipelineStages.id, contacts.stageId))
    .where(and(eq(tasks.workspaceId, ctx.workspace.id), isNull(tasks.doneAt), isNull(tasks.deletedAt), isNull(contacts.deletedAt), eq(pipelineStages.group, "won")))
    .orderBy(asc(tasks.dueDate))
    .limit(200);
}

async function getRow(ctx: Ctx, id: string) {
  const [r] = await db()
    .select()
    .from(meetingReviews)
    .where(and(eq(meetingReviews.id, id), eq(meetingReviews.workspaceId, ctx.workspace.id), isNull(meetingReviews.deletedAt)));
  if (!r) throw new Error("That review was not found.");
  return r;
}

async function getDraft(ctx: Ctx, id: string) {
  const r = await getRow(ctx, id);
  if (r.status !== "draft") throw new Error("This review is finished, so it can no longer be changed.");
  return r;
}

async function commitmentsFor(ctx: Ctx, reviewId: string) {
  const rows = await db()
    .select({
      id: meetingCommitments.id,
      userId: meetingCommitments.userId,
      text: meetingCommitments.text,
      dueDate: meetingCommitments.dueDate,
      taskId: meetingCommitments.taskId,
      taskDoneAt: tasks.doneAt,
      taskDeletedAt: tasks.deletedAt,
      taskDue: tasks.dueDate,
    })
    .from(meetingCommitments)
    .leftJoin(tasks, eq(tasks.id, meetingCommitments.taskId))
    .where(and(eq(meetingCommitments.workspaceId, ctx.workspace.id), eq(meetingCommitments.reviewId, reviewId), isNull(meetingCommitments.deletedAt)))
    .orderBy(asc(meetingCommitments.createdAt));
  return rows.map((c) => ({
    id: c.id,
    userId: c.userId,
    text: c.text,
    dueDate: c.taskDue ?? c.dueDate,
    taskId: c.taskId,
    status: commitmentStatus(c.taskId ? { doneAt: c.taskDoneAt, deletedAt: c.taskDeletedAt, dueDate: c.taskDue ?? c.dueDate } : null, ctx.today),
  }));
}

export async function listReviews(ctx: Ctx) {
  requireView(ctx);
  return db()
    .select({ id: meetingReviews.id, weekFrom: meetingReviews.weekFrom, weekTo: meetingReviews.weekTo, status: meetingReviews.status, completedAt: meetingReviews.completedAt })
    .from(meetingReviews)
    .where(and(eq(meetingReviews.workspaceId, ctx.workspace.id), isNull(meetingReviews.deletedAt)))
    .orderBy(desc(meetingReviews.weekFrom))
    .limit(200);
}

/** Opens the review for the week holding `day`, or returns the one already started. Weeks in the future are refused. */
export async function startReview(ctx: Ctx, raw: unknown) {
  requireRole(ctx, ["owner", "manager"]);
  const { day } = startReviewInput.parse(raw);
  const week = weekOf(day);
  if (week.from > ctx.today) throw new Error("That week has not started yet.");
  await db()
    .insert(meetingReviews)
    .values({ workspaceId: ctx.workspace.id, weekFrom: week.from, weekTo: week.to, createdBy: ctx.userId })
    .onConflictDoNothing();
  const [r] = await db()
    .select({ id: meetingReviews.id })
    .from(meetingReviews)
    .where(and(eq(meetingReviews.workspaceId, ctx.workspace.id), eq(meetingReviews.weekFrom, week.from), isNull(meetingReviews.deletedAt)));
  return { id: r.id, message: `Review for ${rangeLabel(week)} is open.` };
}

export interface ReviewSnapshot {
  report: TeamReport;
  clientWork: ClientWorkItem[];
}

/** Everything the review page shows. Drafts use live numbers; finished reviews show their saved snapshot. */
export async function getReview(ctx: Ctx, id: string) {
  requireView(ctx);
  const r = await getRow(ctx, id);
  const week = { from: r.weekFrom, to: r.weekTo };
  const done = r.status === "completed" && r.snapshot;
  const [members, live, clientWork, commitments, prior] = await Promise.all([
    loadMembers(ctx.workspace.id),
    done ? Promise.resolve(null) : getPerformance(ctx, week),
    done ? Promise.resolve(null) : outstandingClientWork(ctx),
    commitmentsFor(ctx, r.id),
    // Last week's review, so this meeting can check what people said they would do.
    db()
      .select({ id: meetingReviews.id })
      .from(meetingReviews)
      .where(and(eq(meetingReviews.workspaceId, ctx.workspace.id), eq(meetingReviews.weekFrom, addDays(r.weekFrom, -7)), isNull(meetingReviews.deletedAt))),
  ]);
  const snap = done ? (r.snapshot as ReviewSnapshot) : null;
  return {
    review: { id: r.id, week, status: r.status, notes: r.notes ?? "", blockers: r.blockers ?? "", memberNotes: r.memberNotes, completedAt: r.completedAt, completedBy: r.completedBy },
    report: snap?.report ?? live!.report,
    clientWork: snap?.clientWork ?? clientWork!,
    members,
    commitments,
    previous: prior[0] ? { id: prior[0].id, commitments: await commitmentsFor(ctx, prior[0].id) } : null,
    canEdit: r.status === "draft" && ctx.role !== "salesperson",
  };
}

export async function saveReview(ctx: Ctx, raw: unknown) {
  requireRole(ctx, ["owner", "manager"]);
  const input = saveReviewInput.parse(raw);
  const r = await getDraft(ctx, input.id);
  const patch: Partial<typeof meetingReviews.$inferInsert> = {};
  if (input.notes !== undefined) patch.notes = input.notes.trim() || null;
  if (input.blockers !== undefined) patch.blockers = input.blockers.trim() || null;
  if (input.memberNotes) {
    const members = await loadMembers(ctx.workspace.id);
    patch.memberNotes = cleanMemberNotes({ ...r.memberNotes, ...input.memberNotes }, members.map((m) => m.id));
  }
  await db().update(meetingReviews).set(patch).where(and(eq(meetingReviews.id, r.id), eq(meetingReviews.workspaceId, ctx.workspace.id), eq(meetingReviews.status, "draft")));
  return { message: "Saved." };
}

/** A commitment becomes a task assigned to that person, so it lands on their Today. */
export async function addCommitment(ctx: Ctx, raw: unknown) {
  requireRole(ctx, ["owner", "manager"]);
  const input = addCommitmentInput.parse(raw);
  const r = await getDraft(ctx, input.reviewId);
  if (input.dueDate < ctx.today) throw new Error("Pick today or a later day.");
  const members = await loadMembers(ctx.workspace.id);
  if (!members.some((m) => m.id === input.userId)) throw new Error("That person is not on this team.");
  const taskId = uuidv7();
  await db().batch([
    db().insert(tasks).values({
      id: taskId,
      workspaceId: ctx.workspace.id,
      contactId: null,
      kind: "manual",
      title: input.text,
      note: `Commitment from the team meeting for ${rangeLabel({ from: r.weekFrom, to: r.weekTo })}.`,
      dueDate: input.dueDate,
      ownerId: input.userId,
      createdBy: ctx.userId,
    }),
    db().insert(meetingCommitments).values({ workspaceId: ctx.workspace.id, reviewId: r.id, userId: input.userId, text: input.text, dueDate: input.dueDate, taskId, createdBy: ctx.userId }),
    db().insert(activities).values(activityRow(ctx, null, { type: "system", action: "task.created", body: `Task created: ${input.text}`, taskId, onTimeline: false })),
  ]);
  return { message: "Commitment added. It is on their task list." };
}

/** Takes a commitment back while the review is a draft. Its task goes too, unless it is already done. */
export async function removeCommitment(ctx: Ctx, raw: unknown) {
  requireRole(ctx, ["owner", "manager"]);
  const { id } = idInput.parse(raw);
  const [c] = await db()
    .select()
    .from(meetingCommitments)
    .where(and(eq(meetingCommitments.id, id), eq(meetingCommitments.workspaceId, ctx.workspace.id), isNull(meetingCommitments.deletedAt)));
  if (!c) throw new Error("That commitment was not found.");
  await getDraft(ctx, c.reviewId);
  const now = new Date();
  const queries: unknown[] = [db().update(meetingCommitments).set({ deletedAt: now }).where(eq(meetingCommitments.id, c.id))];
  if (c.taskId) {
    queries.push(db().update(tasks).set({ deletedAt: now }).where(and(eq(tasks.id, c.taskId), eq(tasks.workspaceId, ctx.workspace.id), isNull(tasks.doneAt))));
  }
  const d = db();
  await d.batch(queries as unknown as Parameters<typeof d.batch>[0]);
  return { message: "Commitment removed." };
}

/** Saves the numbers as they stand and locks the review. First press wins. */
export async function completeReview(ctx: Ctx, raw: unknown) {
  requireRole(ctx, ["owner", "manager"]);
  const { id } = idInput.parse(raw);
  const r = await getRow(ctx, id);
  // A second press (or a second person) gets a calm answer instead of an error.
  if (r.status !== "draft") return { message: "Already finished." };
  const [{ report }, clientWork] = await Promise.all([getPerformance(ctx, { from: r.weekFrom, to: r.weekTo }), outstandingClientWork(ctx)]);
  const snapshot: ReviewSnapshot = { report, clientWork };
  const done = await db()
    .update(meetingReviews)
    .set({ status: "completed", snapshot, completedBy: ctx.userId, completedAt: new Date() })
    .where(and(eq(meetingReviews.id, r.id), eq(meetingReviews.workspaceId, ctx.workspace.id), eq(meetingReviews.status, "draft")))
    .returning({ id: meetingReviews.id });
  if (!done.length) return { message: "Already finished." };
  return { message: "Review saved to history." };
}

// Kept for callers that only need counts of commitments per review in lists.
export async function commitmentCounts(ctx: Ctx, reviewIds: string[]) {
  if (!reviewIds.length) return new Map<string, number>();
  const rows = await db()
    .select({ reviewId: meetingCommitments.reviewId, n: sql<number>`count(*)::int` })
    .from(meetingCommitments)
    .where(and(eq(meetingCommitments.workspaceId, ctx.workspace.id), inArray(meetingCommitments.reviewId, reviewIds), isNull(meetingCommitments.deletedAt)))
    .groupBy(meetingCommitments.reviewId);
  return new Map(rows.map((r) => [r.reviewId, r.n]));
}
