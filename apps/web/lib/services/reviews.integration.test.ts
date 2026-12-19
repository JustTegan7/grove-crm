import { join } from "node:path";
import { beforeAll, describe, expect, it, vi } from "vitest";

// Runs the real services against an in-process Postgres (PGlite) with every migration applied.
vi.mock("server-only", () => ({}));
vi.mock("../db", async () => {
  const { PGlite } = await import("@electric-sql/pglite");
  const { drizzle } = await import("drizzle-orm/pglite");
  const { schema } = await import("@grove/db");
  const d = drizzle(new PGlite(), { schema }) as unknown as { batch: (q: unknown[]) => Promise<unknown[]> };
  // Neon runs a batch as one transaction; here the queries simply run in order.
  d.batch = async (qs: unknown[]) => {
    const out = [];
    for (const q of qs) out.push(await q);
    return out;
  };
  return { db: () => d };
});

import { migrate } from "drizzle-orm/pglite/migrator";
import { activities, contacts, memberships, pipelineStages, tasks, user, workspaces } from "@grove/db";
import { eq } from "drizzle-orm";
import { db } from "../db";
import type { Ctx } from "./ctx";
import { getPerformance } from "./performance";
import { addCommitment, completeReview, getReview, removeCommitment, saveReview, startReview } from "./reviews";

const WS = "00000000-0000-7000-8000-0000000000a1";
const NEW = "00000000-0000-7000-8000-0000000000b1";
const WON = "00000000-0000-7000-8000-0000000000b2";
const CLIENT = "00000000-0000-7000-8000-0000000000c1";
const owner: Ctx = { userId: "boss", name: "Boss", email: "b@x.com", role: "owner", workspace: { id: WS, name: "W", timezone: "America/Los_Angeles", visibility: "team", emailFooter: null }, today: "2026-12-19" };

beforeAll(async () => {
  const d = db() as never;
  await migrate(d, { migrationsFolder: join(__dirname, "../../../../packages/db/migrations") });
  await db().insert(user).values([
    { id: "boss", name: "Boss", email: "b@x.com" },
    { id: "rep", name: "Rep", email: "r@x.com" },
    { id: "quiet", name: "Quiet", email: "q@x.com" },
  ]);
  await db().insert(workspaces).values({ id: WS, name: "W" });
  await db().insert(memberships).values([
    { workspaceId: WS, userId: "boss", role: "owner" },
    { workspaceId: WS, userId: "rep" },
    { workspaceId: WS, userId: "quiet" },
  ]);
  await db().insert(pipelineStages).values([
    { id: NEW, workspaceId: WS, key: "new", label: "New", position: 0, color: "#000", group: "active", isDefaultNew: true },
    { id: WON, workspaceId: WS, key: "client", label: "Client", position: 1, color: "#000", group: "won" },
  ]);
  await db().insert(contacts).values({ id: CLIENT, workspaceId: WS, name: "Acme", stageId: WON, ownerId: "rep" });
  await db().insert(tasks).values([
    { workspaceId: WS, contactId: CLIENT, kind: "client", title: "Monthly check-in", dueDate: "2026-12-10", ownerId: "rep" },
    // Owned by rep, done by boss on Tuesday at 10 PM Pacific (Wednesday in UTC).
    { workspaceId: WS, contactId: CLIENT, kind: "manual", title: "Send proof", dueDate: "2026-12-15", ownerId: "rep", doneAt: new Date("2026-12-16T06:00:00Z"), completedBy: "boss" },
  ]);
  await db().insert(activities).values([
    { workspaceId: WS, contactId: CLIENT, type: "call", body: "c", action: "call", origin: "human", actorId: "rep", createdAt: new Date("2026-12-15T18:00:00Z") },
    { workspaceId: WS, contactId: CLIENT, type: "call", body: "c", action: "call", origin: "human", actorId: "rep", createdAt: new Date("2026-12-09T18:00:00Z") },
    { workspaceId: WS, contactId: CLIENT, type: "email", body: "auto", action: "email", origin: "automated", createdAt: new Date("2026-12-16T18:00:00Z") },
  ]);
}, 60_000);

describe("performance against real SQL", () => {
  it("builds the week with everyone, credits the person who finished the task, and keeps automatic work out", async () => {
    const { report } = await getPerformance(owner, { from: "2026-12-14", to: "2026-12-20" });
    const by = Object.fromEntries(report.members.map((m) => [m.id, m]));
    expect(by.rep).toMatchObject({ activities: 1, tasksCompleted: 0, open: 1, overdue: 1 });
    expect(by.rep.previous.activities).toBe(1);
    expect(by.boss.tasksCompleted).toBe(1);
    expect(by.quiet).toMatchObject({ activities: 0, tasksCompleted: 0 });
    expect(report.team.origin.automated).toBe(1);
  });
});

describe("meeting review flow", () => {
  let id = "";
  it("starts once per week", async () => {
    id = (await startReview(owner, { day: "2026-12-17" })).id;
    expect((await startReview(owner, { day: "2026-12-14" })).id).toBe(id);
  });

  it("turns a commitment into a task for that person, and removing it removes the task", async () => {
    await addCommitment(owner, { reviewId: id, userId: "rep", text: "Book 5 demos", dueDate: "2026-12-25" });
    await addCommitment(owner, { reviewId: id, userId: "quiet", text: "Call 20 leads", dueDate: "2026-12-25" });
    let r = await getReview(owner, id);
    expect(r.commitments.map((c) => [c.userId, c.status])).toEqual([["rep", "open"], ["quiet", "open"]]);
    const [t] = await db().select().from(tasks).where(eq(tasks.title, "Book 5 demos"));
    expect(t).toMatchObject({ ownerId: "rep", createdBy: "boss", dueDate: "2026-12-25", kind: "manual" });
    await removeCommitment(owner, { id: r.commitments[1].id });
    r = await getReview(owner, id);
    expect(r.commitments).toHaveLength(1);
    const [gone] = await db().select().from(tasks).where(eq(tasks.title, "Call 20 leads"));
    expect(gone.deletedAt).not.toBeNull();
  });

  it("shows outstanding client work by stage group", async () => {
    const r = await getReview(owner, id);
    expect(r.clientWork.map((w) => w.title)).toEqual(["Monthly check-in"]);
  });

  it("saves notes, then finishing locks it with a snapshot", async () => {
    await saveReview(owner, { id, blockers: "Waiting on logo", memberNotes: { rep: "Strong week", stranger: "x" } });
    expect(await completeReview(owner, { id })).toMatchObject({ message: "Review saved to history." });
    expect(await completeReview(owner, { id })).toMatchObject({ message: "Already finished." });
    await expect(saveReview(owner, { id, notes: "late" })).rejects.toThrow(/finished/);
    // New work after finishing does not change the saved numbers.
    await db().insert(activities).values({ workspaceId: WS, contactId: CLIENT, type: "call", body: "late", action: "call", origin: "human", actorId: "rep", createdAt: new Date("2026-12-17T18:00:00Z") });
    const r = await getReview(owner, id);
    expect(r.review).toMatchObject({ status: "completed", blockers: "Waiting on logo", memberNotes: { rep: "Strong week" } });
    expect(r.report.members.find((m) => m.id === "rep")?.activities).toBe(1);
    expect(r.canEdit).toBe(false);
  });

  it("next week's review shows how last week's commitments went", async () => {
    const next = await startReview({ ...owner, today: "2026-12-28" }, { day: "2026-12-21" });
    const r = await getReview({ ...owner, today: "2026-12-28" }, next.id);
    expect(r.previous?.commitments.map((c) => [c.text, c.status])).toEqual([["Book 5 demos", "overdue"]]);
  });
});
