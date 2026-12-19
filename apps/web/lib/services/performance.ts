import "server-only";
import { and, desc, eq, inArray, isNotNull, isNull, sql } from "drizzle-orm";
import { activities, contacts, memberGoals, tasks } from "@grove/db";
import { buildReport, performanceInput, previousRange, resolveRange, setGoalsInput, type DayRange } from "@grove/core";
import { db } from "../db";
import { canSeeAll, requireRole, type Ctx } from "./ctx";
import { loadMembers } from "./workspace";

// Team performance reports. Owners and managers see everyone. Salespeople see only their own numbers in a
// private workspace, and the team view in a shared one, matching who can see whose businesses and tasks.

/** The day an activity counts for: the logged day if backdated, otherwise its creation day in the workspace time zone. */
const activityDay = (tz: string) => sql<string>`coalesce(${activities.occurredOn}, (${activities.createdAt} at time zone ${tz})::date)::text`;
const doneDay = (tz: string) => sql<string>`(${tasks.doneAt} at time zone ${tz})::date::text`;

/** Members this person may see reports for. */
async function visibleMembers(ctx: Ctx) {
  const members = await loadMembers(ctx.workspace.id);
  return canSeeAll(ctx) ? members : members.filter((m) => m.id === ctx.userId);
}

export async function getPerformance(ctx: Ctx, raw: unknown) {
  const input = performanceInput.parse(raw ?? {});
  const range = resolveRange(input, ctx.today);
  const prev = previousRange(range);
  const tz = ctx.workspace.timezone;
  const members = await visibleMembers(ctx);
  const ids = members.map((m) => m.id);
  const ws = ctx.workspace.id;
  const seeAll = canSeeAll(ctx);
  const day = activityDay(tz);
  const dday = doneDay(tz);

  const [events, done, open, goals] = await Promise.all([
    // Human rows are limited to visible members. Automated and untracked rows feed only the team split, which
    // a salesperson in a private workspace does not get (seeAll false limits them to their own rows).
    db()
      .select({ actorId: activities.actorId, action: activities.action, origin: activities.origin, day })
      .from(activities)
      .where(and(eq(activities.workspaceId, ws), isNull(activities.deletedAt), sql`${day} between ${prev.from} and ${range.to}`, seeAll ? undefined : eq(activities.actorId, ctx.userId))),
    db()
      .select({ completedBy: tasks.completedBy, auto: sql<boolean>`${tasks.autoSentAt} is not null`, day: dday })
      .from(tasks)
      .where(and(eq(tasks.workspaceId, ws), isNotNull(tasks.doneAt), isNull(tasks.deletedAt), sql`${dday} between ${prev.from} and ${range.to}`, seeAll ? undefined : eq(tasks.completedBy, ctx.userId))),
    ids.length
      ? db()
          .select({ ownerId: tasks.ownerId, dueDate: tasks.dueDate })
          .from(tasks)
          .leftJoin(contacts, eq(contacts.id, tasks.contactId))
          .where(and(eq(tasks.workspaceId, ws), isNull(tasks.doneAt), isNull(tasks.deletedAt), inArray(tasks.ownerId, ids), sql`(${contacts.id} is null or ${contacts.deletedAt} is null)`))
      : Promise.resolve([]),
    ids.length
      ? db()
          .select({ userId: memberGoals.userId, metric: memberGoals.metric, target: memberGoals.weeklyTarget })
          .from(memberGoals)
          .where(and(eq(memberGoals.workspaceId, ws), isNull(memberGoals.deletedAt), inArray(memberGoals.userId, ids)))
      : Promise.resolve([]),
  ]);

  const report = buildReport({ range, today: ctx.today, members: members.map((m) => ({ id: m.id, name: m.name })), events, done, open, goals });
  return { report, canSeeAll: seeAll, canSetGoals: ctx.role !== "salesperson" };
}

/** One person's activity in a range, newest first, with business names for links. */
export async function getMemberActivity(ctx: Ctx, raw: unknown) {
  const input = performanceInput.parse(raw ?? {});
  const userId = input.userId ?? ctx.userId;
  const members = await visibleMembers(ctx);
  const member = members.find((m) => m.id === userId);
  // Someone you cannot see behaves as not found, like a hidden business.
  if (!member) throw new Error("That teammate was not found.");
  const range = resolveRange(input, ctx.today);
  const day = activityDay(ctx.workspace.timezone);
  const rows = await db()
    .select({ id: activities.id, action: activities.action, type: activities.type, body: activities.body, day, contactId: activities.contactId, contactName: contacts.name, contactDeleted: contacts.deletedAt })
    .from(activities)
    .leftJoin(contacts, eq(contacts.id, activities.contactId))
    .where(and(eq(activities.workspaceId, ctx.workspace.id), eq(activities.actorId, userId), eq(activities.origin, "human"), isNull(activities.deletedAt), sql`${day} between ${range.from} and ${range.to}`))
    .orderBy(desc(day), desc(activities.createdAt))
    .limit(300);
  return {
    member: { id: member.id, name: member.name },
    range,
    // A deleted business keeps its name but loses the link.
    rows: rows.map((r) => ({ ...r, contactId: r.contactDeleted ? null : r.contactId })),
  };
}

/** Replace one teammate's weekly goals. A target of 0 removes that goal. Owners and managers only. */
export async function setGoals(ctx: Ctx, raw: unknown) {
  requireRole(ctx, ["owner", "manager"]);
  const input = setGoalsInput.parse(raw);
  const members = await loadMembers(ctx.workspace.id);
  if (!members.some((m) => m.id === input.userId)) throw new Error("That person is not on this team.");
  const ws = ctx.workspace.id;
  const now = new Date();
  const keep = input.goals.filter((g) => g.target > 0);
  const d = db();
  const queries: unknown[] = [
    // Soft delete the current set, then insert the new one. The unique index only covers live rows.
    d.update(memberGoals).set({ deletedAt: now }).where(and(eq(memberGoals.workspaceId, ws), eq(memberGoals.userId, input.userId), isNull(memberGoals.deletedAt))),
  ];
  if (keep.length) {
    queries.push(d.insert(memberGoals).values(keep.map((g) => ({ workspaceId: ws, userId: input.userId, metric: g.metric, weeklyTarget: g.target, setBy: ctx.userId }))));
  }
  await d.batch(queries as unknown as Parameters<typeof d.batch>[0]);
  return { message: keep.length ? "Goals saved." : "Goals cleared." };
}

export type { DayRange };
