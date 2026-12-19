import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { and, eq, isNull, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { beforeAll, describe, expect, it } from "vitest";
import * as schema from "./schema";
import { activities, contacts, meetingCommitments, meetingReviews, memberGoals, memberships, pipelineStages, tasks, user, workspaces } from "./schema";

// Runs every migration against a real (in-process) Postgres, then checks the rules activity tracking relies on.

const dir = join(__dirname, "..", "migrations");
const pg = new PGlite();
const db = drizzle(pg, { schema });

const WS1 = "00000000-0000-7000-8000-0000000000a1";
const WS2 = "00000000-0000-7000-8000-0000000000a2";
const STAGE1 = "00000000-0000-7000-8000-0000000000b1";
const STAGE2 = "00000000-0000-7000-8000-0000000000b2";
const C1 = "00000000-0000-7000-8000-0000000000c1";
const T1 = "00000000-0000-7000-8000-0000000000d1";

beforeAll(async () => {
  await migrate(db, { migrationsFolder: dir });
  await db.insert(user).values([
    { id: "u1", name: "Rep", email: "rep@x.com" },
    { id: "u2", name: "Manager", email: "mgr@x.com" },
  ]);
  await db.insert(workspaces).values([
    { id: WS1, name: "One" },
    { id: WS2, name: "Two" },
  ]);
  await db.insert(memberships).values([
    { workspaceId: WS1, userId: "u1" },
    { workspaceId: WS1, userId: "u2", role: "manager" },
  ]);
  await db.insert(pipelineStages).values([
    { id: STAGE1, workspaceId: WS1, key: "new", label: "New", position: 0, color: "#000", group: "active" },
    { id: STAGE2, workspaceId: WS2, key: "new", label: "New", position: 0, color: "#000", group: "active" },
  ]);
  await db.insert(contacts).values({ id: C1, workspaceId: WS1, name: "Biz", stageId: STAGE1, ownerId: "u1" });
  await db.insert(tasks).values({ id: T1, workspaceId: WS1, contactId: C1, kind: "manual", title: "Call", dueDate: "2026-12-14", ownerId: "u2" });
}, 60_000);

describe("migration 0016 (activity tracking)", () => {
  it("can run again on a database that already has it", async () => {
    const file = readdirSync(dir).find((f) => f.startsWith("0016_"))!;
    for (const stmt of readFileSync(join(dir, file), "utf8").split("--> statement-breakpoint")) {
      if (stmt.trim()) await pg.exec(stmt);
    }
  });

  it("keeps old rows as they were: no action or origin is invented", async () => {
    await pg.exec(`insert into activities (id, workspace_id, contact_id, type, body) values ('00000000-0000-7000-8000-0000000000e0', '${WS1}', '${C1}', 'note', 'old row')`);
    const [r] = await db.select().from(activities).where(eq(activities.body, "old row"));
    expect(r.action).toBeNull();
    expect(r.origin).toBeNull();
    expect(r.actorId).toBeNull();
    expect(r.onTimeline).toBe(true);
  });

  it("accepts an activity with no business (work outside Grove)", async () => {
    await db.insert(activities).values({ workspaceId: WS1, contactId: null, type: "note", body: "Networking event", action: "meeting", origin: "human", actorId: "u1", onTimeline: false });
    const rows = await db.select().from(activities).where(eq(activities.body, "Networking event"));
    expect(rows).toHaveLength(1);
  });
});

describe("dedupe keys", () => {
  const key = `task.completed:${T1}`;
  const event = (ws: string) => ({ workspaceId: ws, contactId: ws === WS1 ? C1 : null, type: "system" as const, body: "Completed: Call", action: "task.completed", origin: "human", actorId: "u1", dedupeKey: key });

  it("records a retried event once", async () => {
    await db.insert(activities).values(event(WS1)).onConflictDoNothing();
    await db.insert(activities).values(event(WS1)).onConflictDoNothing();
    const live = await db.select().from(activities).where(and(eq(activities.dedupeKey, key), eq(activities.workspaceId, WS1), isNull(activities.deletedAt)));
    expect(live).toHaveLength(1);
  });

  it("fails loudly without onConflictDoNothing, so a duplicate can never slip in", async () => {
    await expect(db.insert(activities).values(event(WS1))).rejects.toThrow();
  });

  it("is scoped to the workspace", async () => {
    await db.insert(activities).values(event(WS2)).onConflictDoNothing();
    const other = await db.select().from(activities).where(and(eq(activities.dedupeKey, key), eq(activities.workspaceId, WS2)));
    expect(other).toHaveLength(1);
  });

  it("frees the key after undo (soft delete), so redoing the action is recorded again", async () => {
    await db.update(activities).set({ deletedAt: new Date() }).where(and(eq(activities.dedupeKey, key), eq(activities.workspaceId, WS1)));
    await db.insert(activities).values(event(WS1)).onConflictDoNothing();
    const all = await db.select().from(activities).where(and(eq(activities.dedupeKey, key), eq(activities.workspaceId, WS1)));
    expect(all).toHaveLength(2);
    expect(all.filter((a) => !a.deletedAt)).toHaveLength(1);
  });
});

describe("task completion", () => {
  // The same conditional update completeTask uses.
  const claim = (by: string | null, ws = WS1) =>
    db
      .update(tasks)
      .set({ doneAt: new Date(), completedBy: by })
      .where(and(eq(tasks.id, T1), eq(tasks.workspaceId, ws), isNull(tasks.doneAt), isNull(tasks.deletedAt)))
      .returning({ id: tasks.id });

  it("cannot be claimed from another workspace", async () => {
    expect(await claim("u1", WS2)).toHaveLength(0);
  });

  it("first press wins, and is credited to whoever pressed it, not the owner", async () => {
    const [a, b] = await Promise.all([claim("u1"), claim("u2")]);
    expect(a.length + b.length).toBe(1);
    const [t] = await db.select().from(tasks).where(eq(tasks.id, T1));
    expect(t.ownerId).toBe("u2");
    expect(t.completedBy).toBe(a.length ? "u1" : "u2");
  });

  it("undo clears who completed it", async () => {
    await db.update(tasks).set({ doneAt: null, completedBy: null }).where(eq(tasks.id, T1));
    const [t] = await db.select({ doneAt: tasks.doneAt, completedBy: tasks.completedBy }).from(tasks).where(eq(tasks.id, T1));
    expect(t).toEqual({ doneAt: null, completedBy: null });
  });

  it("deleting a task keeps its events, with the link cleared", async () => {
    const [row] = await db.insert(activities).values({ workspaceId: WS1, type: "system", body: "Task created: Call", action: "task.created", origin: "automated", taskId: T1, onTimeline: false }).returning();
    await db.delete(tasks).where(eq(tasks.id, T1));
    const [after] = await db.select({ taskId: activities.taskId }).from(activities).where(eq(activities.id, row.id));
    expect(after.taskId).toBeNull();
    const [{ n }] = await db.select({ n: sql<number>`count(*)::int` }).from(activities).where(eq(activities.id, row.id));
    expect(n).toBe(1);
  });
});

describe("team performance (0017)", () => {
  it("counts an activity on the workspace's day, not the UTC day", async () => {
    // 11:30 PM Sunday in Los Angeles is already Monday in UTC.
    await db.insert(activities).values({ workspaceId: WS1, type: "note", body: "late call", action: "call", origin: "human", actorId: "u1", createdAt: new Date("2026-12-21T07:30:00Z") });
    const tz = "America/Los_Angeles";
    const day = sql<string>`coalesce(${activities.occurredOn}, (${activities.createdAt} at time zone ${tz})::date)::text`;
    const [r] = await db.select({ day }).from(activities).where(eq(activities.body, "late call"));
    expect(r.day).toBe("2026-12-20");
  });

  it("uses the backdated day when there is one", async () => {
    await db.insert(activities).values({ workspaceId: WS1, type: "note", body: "backdated", action: "visit", origin: "human", actorId: "u1", occurredOn: "2026-12-10" });
    const tz = "America/Los_Angeles";
    const day = sql<string>`coalesce(${activities.occurredOn}, (${activities.createdAt} at time zone ${tz})::date)::text`;
    const [r] = await db.select({ day }).from(activities).where(eq(activities.body, "backdated"));
    expect(r.day).toBe("2026-12-10");
  });

  it("keeps one live goal per person and metric, and lets a replaced set be saved again", async () => {
    const goal = { workspaceId: WS1, userId: "u1", metric: "call", weeklyTarget: 20 };
    await db.insert(memberGoals).values(goal);
    await expect(db.insert(memberGoals).values(goal)).rejects.toThrow();
    await db.update(memberGoals).set({ deletedAt: new Date() }).where(eq(memberGoals.userId, "u1"));
    await db.insert(memberGoals).values({ ...goal, weeklyTarget: 25 });
    const live = await db.select().from(memberGoals).where(and(eq(memberGoals.userId, "u1"), isNull(memberGoals.deletedAt)));
    expect(live.map((g) => g.weeklyTarget)).toEqual([25]);
  });
});

describe("meeting reviews (0018)", () => {
  it("allow one live review per workspace per week", async () => {
    const r = { workspaceId: WS1, weekFrom: "2026-12-14", weekTo: "2026-12-20" };
    await db.insert(meetingReviews).values(r).onConflictDoNothing();
    await db.insert(meetingReviews).values(r).onConflictDoNothing();
    await db.insert(meetingReviews).values({ ...r, workspaceId: WS2 }).onConflictDoNothing();
    const rows = await db.select().from(meetingReviews).where(eq(meetingReviews.weekFrom, "2026-12-14"));
    expect(rows).toHaveLength(2);
    expect(rows.find((x) => x.workspaceId === WS1)?.memberNotes).toEqual({});
  });

  it("keep a commitment when its task is deleted, with the link cleared", async () => {
    const [rev] = await db.select().from(meetingReviews).where(eq(meetingReviews.workspaceId, WS1));
    const [t] = await db.insert(tasks).values({ workspaceId: WS1, kind: "manual", title: "Book 5 demos", dueDate: "2026-12-25", ownerId: "u1" }).returning();
    const [c] = await db.insert(meetingCommitments).values({ workspaceId: WS1, reviewId: rev.id, userId: "u1", text: "Book 5 demos", dueDate: "2026-12-25", taskId: t.id }).returning();
    await db.delete(tasks).where(eq(tasks.id, t.id));
    const [after] = await db.select().from(meetingCommitments).where(eq(meetingCommitments.id, c.id));
    expect(after.taskId).toBeNull();
  });
});
