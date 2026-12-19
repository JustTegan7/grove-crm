import { join } from "node:path";
import { beforeAll, describe, expect, it, vi } from "vitest";

// The fulfillment workflow end to end, through the real services, on an in-process Postgres with every migration.
vi.mock("server-only", () => ({}));
vi.mock("../db", async () => {
  const { PGlite } = await import("@electric-sql/pglite");
  const { drizzle } = await import("drizzle-orm/pglite");
  const { schema } = await import("@grove/db");
  const d = drizzle(new PGlite(), { schema }) as unknown as { batch: (q: unknown[]) => Promise<unknown[]> };
  d.batch = async (qs: unknown[]) => {
    const out = [];
    for (const q of qs) out.push(await q);
    return out;
  };
  return { db: () => d };
});

import { migrate } from "drizzle-orm/pglite/migrator";
import { and, eq, isNull } from "drizzle-orm";
import { activities, contacts, memberships, pipelineStages, tasks, user, workflowRuns, workspaces } from "@grove/db";
import { db } from "../db";
import type { Ctx } from "./ctx";
import { assignOwner, moveStage } from "./contacts";
import { completeTask, deleteTask, listOpenTasks, reassignTask, setTaskBlocked } from "./tasks";
import { applyUndo } from "./undo";
import { updateContact } from "./contacts";
import { createBlankWorkflow, getRunView, getWorkflowEditor, requestDemo, saveWorkflow, saveWorkflowSettings } from "./workflows";

const WS = "00000000-0000-7000-8000-0000000000a1";
const S = { new: "00000000-0000-7000-8000-0000000000b1", contacted: "00000000-0000-7000-8000-0000000000b2", client: "00000000-0000-7000-8000-0000000000b3", dnc: "00000000-0000-7000-8000-0000000000b4" };
const BIZ = "00000000-0000-7000-8000-0000000000c1";
const BIZ2 = "00000000-0000-7000-8000-0000000000c2";
const ws = { id: WS, name: "W", timezone: "America/Los_Angeles", visibility: "team" as const, emailFooter: null };
const as = (userId: string, role: Ctx["role"]): Ctx => ({ userId, name: userId, email: `${userId}@x.com`, role, workspace: ws, today: "2026-12-19" });
const boss = as("boss", "owner");
const rep = as("rep", "salesperson");
const dev = as("dev", "salesperson");

const openTasks = (contactId: string) => db().select().from(tasks).where(and(eq(tasks.contactId, contactId), isNull(tasks.doneAt), isNull(tasks.deletedAt)));
const taskFor = async (contactId: string, key: string) => (await openTasks(contactId)).find((t) => t.workflowStepKey === key)!;
const actions = async (contactId: string) => (await db().select().from(activities).where(and(eq(activities.contactId, contactId), isNull(activities.deletedAt)))).map((a) => a.action);

beforeAll(async () => {
  process.env.BETTER_AUTH_SECRET = "test-secret-test-secret-test-secret";
  await migrate(db() as never, { migrationsFolder: join(__dirname, "../../../../packages/db/migrations") });
  await db().insert(user).values(["boss", "rep", "dev"].map((id) => ({ id, name: id, email: `${id}@x.com` })));
  await db().insert(workspaces).values({ id: WS, name: "W", template: "agency" });
  await db().insert(memberships).values([
    { workspaceId: WS, userId: "boss", role: "owner" },
    { workspaceId: WS, userId: "rep" },
    { workspaceId: WS, userId: "dev" },
  ]);
  await db().insert(pipelineStages).values([
    { id: S.new, workspaceId: WS, key: "new", label: "New Lead", position: 0, color: "#000", group: "active", cadenceBehavior: "start", isDefaultNew: true },
    { id: S.contacted, workspaceId: WS, key: "contacted", label: "Contacted", position: 1, color: "#000", group: "active", cadenceBehavior: "stop" },
    { id: S.client, workspaceId: WS, key: "client", label: "Client", position: 2, color: "#000", group: "won", cadenceBehavior: "stop", checkinDays: 30 },
    { id: S.dnc, workspaceId: WS, key: "dnc", label: "Do Not Contact", position: 3, color: "#000", group: "parked", cadenceBehavior: "stop", clearsTasks: true },
  ]);
  await db().insert(contacts).values([
    { id: BIZ, workspaceId: WS, name: "Moon Cafe", stageId: S.contacted, ownerId: "rep" },
    { id: BIZ2, workspaceId: WS, name: "Signed Straight Away", stageId: S.contacted, ownerId: "rep" },
  ]);
}, 60_000);

describe("fulfillment workflow, demo to launch", () => {
  it("a manager picks who builds; salespeople cannot", async () => {
    const devSteps = ["build_demo", "build_site", "launch_domain", "launch_checks", "go_live"];
    const steps = ["build_demo", "demo_followup", "kickoff", "brand_assets", "domain_access", "build_site", "client_review", "launch_domain", "launch_checks", "go_live"].map((key) => ({
      key,
      to: devSteps.includes(key) ? ("user" as const) : ("owner" as const),
      userId: devSteps.includes(key) ? "dev" : null,
      dueDays: 2,
    }));
    await expect(saveWorkflowSettings(rep, { steps })).rejects.toThrow(/access/);
    await saveWorkflowSettings(boss, { steps });
  });

  it("Request demo gives the developer a task, once", async () => {
    await requestDemo(rep, { id: BIZ });
    await expect(requestDemo(rep, { id: BIZ })).rejects.toThrow(/already/);
    const t = await taskFor(BIZ, "build_demo");
    expect(t).toMatchObject({ ownerId: "dev", followsOwner: false, title: "Build the demo site" });
    expect(await actions(BIZ)).toContain("demo.requested");
  });

  it("the developer must give the demo link, then the salesperson gets the follow-up", async () => {
    const t = await taskFor(BIZ, "build_demo");
    await expect(completeTask(dev, { id: t.id })).rejects.toThrow(/demo link/);
    expect((await taskFor(BIZ, "build_demo")).doneAt).toBeNull();
    await expect(completeTask(dev, { id: t.id, url: "not a link" })).rejects.toThrow();
    const r = await completeTask(dev, { id: t.id, url: "https://moon-cafe-demo.vercel.app" });
    expect(r.message).toMatch(/Send the demo and follow up/);
    expect(await taskFor(BIZ, "demo_followup")).toMatchObject({ ownerId: "rep", followsOwner: true });
    const [done] = await db().select().from(tasks).where(eq(tasks.id, t.id));
    expect(done.completedBy).toBe("dev");
    const demo = (await db().select().from(activities).where(eq(activities.action, "demo.completed")))[0];
    expect(demo).toMatchObject({ actorId: "dev", origin: "human" });
    const view = await getRunView(rep, BIZ);
    expect(view.run?.phases[0].steps[0]).toMatchObject({ status: "done", url: "https://moon-cafe-demo.vercel.app", completedBy: "dev" });
  });

  it("becoming a client starts onboarding, and undo takes it back", async () => {
    await completeTask(rep, { id: (await taskFor(BIZ, "demo_followup")).id });
    const moved = await moveStage(rep, { id: BIZ, stageId: S.client });
    expect(moved.message).toMatch(/Onboarding started/);
    expect((await openTasks(BIZ)).filter((t) => t.workflowStepKey).map((t) => t.workflowStepKey).sort()).toEqual(["brand_assets", "domain_access", "kickoff"]);
    await applyUndo(rep, moved.undo);
    expect((await openTasks(BIZ)).filter((t) => t.workflowStepKey)).toHaveLength(0);
    const [run] = await db().select().from(workflowRuns).where(eq(workflowRuns.contactId, BIZ));
    expect(run.signedAt).toBeNull();
    await moveStage(rep, { id: BIZ, stageId: S.client });
    expect((await openTasks(BIZ)).filter((t) => t.workflowStepKey)).toHaveLength(3);
  });

  it("finishing the onboarding checklist starts the build for the developer", async () => {
    for (const key of ["kickoff", "brand_assets", "domain_access"]) await completeTask(rep, { id: (await taskFor(BIZ, key)).id });
    expect(await taskFor(BIZ, "build_site")).toMatchObject({ ownerId: "dev", followsOwner: false });
    expect(await actions(BIZ)).toContain("client.onboarded");
  });

  it("changing the business owner leaves the developer's task alone", async () => {
    await assignOwner(boss, { id: BIZ, ownerId: "boss" });
    expect((await taskFor(BIZ, "build_site")).ownerId).toBe("dev");
  });

  it("Do Not Contact clears sales tasks but never the developer's work", async () => {
    await moveStage(boss, { id: BIZ, stageId: S.dnc });
    expect(await taskFor(BIZ, "build_site")).toBeTruthy();
    await moveStage(boss, { id: BIZ, stageId: S.client });
  });

  it("a task can be marked blocked and handed off, within the rules", async () => {
    const build = await taskFor(BIZ, "build_site");
    await setTaskBlocked(dev, { id: build.id, reason: "Waiting on photos" });
    expect((await taskFor(BIZ, "build_site")).blockedReason).toBe("Waiting on photos");
    await setTaskBlocked(dev, { id: build.id, reason: "" });
    expect((await taskFor(BIZ, "build_site")).blockedReason).toBeNull();
    await expect(reassignTask(rep, { id: build.id, ownerId: "rep" })).rejects.toThrow(/your own/);
    const moved = await reassignTask(boss, { id: build.id, ownerId: "rep" });
    await applyUndo(boss, moved.undo);
    expect(await taskFor(BIZ, "build_site")).toMatchObject({ ownerId: "dev", followsOwner: false });
  });

  it("build, review, launch checks, then the live link finishes the workflow and sets the live site", async () => {
    await completeTask(dev, { id: (await taskFor(BIZ, "build_site")).id });
    expect((await taskFor(BIZ, "client_review")).ownerId).toBe("boss");
    await completeTask(boss, { id: (await taskFor(BIZ, "client_review")).id });
    await completeTask(dev, { id: (await taskFor(BIZ, "launch_domain")).id });
    await completeTask(dev, { id: (await taskFor(BIZ, "launch_checks")).id });
    // No tier set, so package-only steps stay in rather than silently dropping work.
    await completeTask(boss, { id: (await taskFor(BIZ, "business_profile")).id });
    await completeTask(dev, { id: (await taskFor(BIZ, "seo_setup")).id });
    expect(await taskFor(BIZ, "store_setup")).toBeUndefined();
    const live = await taskFor(BIZ, "go_live");
    const r = await completeTask(dev, { id: live.id, url: "https://mooncafe.com" });
    expect(r.message).toMatch(/Workflow finished/);
    const [run] = await db().select().from(workflowRuns).where(eq(workflowRuns.contactId, BIZ));
    expect(run.status).toBe("completed");
    const [c] = await db().select().from(contacts).where(eq(contacts.id, BIZ));
    expect(c).toMatchObject({ siteUrl: "https://mooncafe.com", launchDate: "2026-12-19" });
    expect(await actions(BIZ)).toContain("site.launched");

    // Undo puts the run back to the last step.
    await applyUndo(dev, r.undo);
    const [again] = await db().select().from(workflowRuns).where(eq(workflowRuns.contactId, BIZ));
    expect(again.status).toBe("active");
    expect((await taskFor(BIZ, "go_live")).doneAt).toBeNull();
    await completeTask(dev, { id: live.id, url: "https://mooncafe.com" });
  });

  it("a business that signs with no demo starts at onboarding", async () => {
    await moveStage(rep, { id: BIZ2, stageId: S.client });
    const view = await getRunView(rep, BIZ2);
    const all = view.run!.phases.flatMap((p) => p.steps);
    expect(all.filter((s) => s.status === "skipped" && !s.notInPackage).map((s) => s.key)).toEqual(["build_demo", "demo_followup"]);
    // No add-ons picked, so add-on steps are out.
    expect(all.filter((s) => s.notInPackage).map((s) => s.key)).toEqual(["store_setup", "booking_setup"]);
    expect(all.filter((s) => s.status === "ready").map((s) => s.key)).toEqual(["kickoff", "brand_assets", "domain_access"]);
  });

  it("Today knows which tasks need a link, and workflow steps cannot be deleted like reminders", async () => {
    const BIZ3 = "00000000-0000-7000-8000-0000000000c3";
    await db().insert(contacts).values({ id: BIZ3, workspaceId: WS, name: "Third", stageId: S.contacted, ownerId: "rep" });
    await requestDemo(rep, { id: BIZ3 });
    const mine = await listOpenTasks(dev, { mine: true });
    const t = mine.find((x) => x.contactId === BIZ3)!;
    expect(t).toMatchObject({ needsUrl: "demo", workflowStepKey: "build_demo" });
    await expect(deleteTask(dev, { id: t.id })).rejects.toThrow(/workflow step/);
  });

  it("package and add-ons decide the steps, and changing them mid-run adds or removes work", async () => {
    const BIZ4 = "00000000-0000-7000-8000-0000000000c4";
    await db().insert(contacts).values({ id: BIZ4, workspaceId: WS, name: "Basic Bakery", stageId: S.contacted, ownerId: "rep", tier: "Basic" });
    await moveStage(rep, { id: BIZ4, stageId: S.client });
    for (const key of ["kickoff", "brand_assets", "domain_access"]) await completeTask(rep, { id: (await taskFor(BIZ4, key)).id });
    let steps = (await getRunView(rep, BIZ4)).run!.phases.flatMap((p) => p.steps);
    expect(steps.filter((x) => x.notInPackage).map((x) => x.key).sort()).toEqual(["booking_setup", "business_profile", "seo_setup", "store_setup"]);
    expect(await taskFor(BIZ4, "build_site")).toBeTruthy();

    // Upgrade to Elite with an online store while the build is underway.
    const [row] = await db().select().from(contacts).where(eq(contacts.id, BIZ4));
    const saved = await updateContact(rep, { id: BIZ4, name: row.name, tier: "Elite", addOns: "online_store" });
    expect(saved.message).toMatch(/steps added/);
    // Nobody was set for this step, so it goes to whoever started the workflow (rep moved it to Client).
    expect(await taskFor(BIZ4, "store_setup")).toMatchObject({ ownerId: "rep", followsOwner: false });
    steps = (await getRunView(rep, BIZ4)).run!.phases.flatMap((p) => p.steps);
    expect(steps.find((x) => x.key === "seo_setup")?.status).toBe("waiting");
    expect((await getRunView(rep, BIZ4)).run?.packageLabel).toBe("Elite");

    // Dropping the store removes its open task; finished work is never undone.
    const back = await updateContact(rep, { id: BIZ4, name: row.name, tier: "Elite", addOns: "" });
    expect(back.message).toMatch(/steps removed/);
    expect(await taskFor(BIZ4, "store_setup")).toBeUndefined();
    expect(await taskFor(BIZ4, "build_site")).toBeTruthy();
  });

  it("the editor: owners and managers only, people must be on the team, and the result must be valid", async () => {
    const { workflow } = await getWorkflowEditor(boss);
    const def = structuredClone(workflow!.def);
    await expect(saveWorkflow(rep, { name: "W", definition: def })).rejects.toThrow(/access/);
    def.steps[0].assign = { to: "user", userId: "stranger" };
    await expect(saveWorkflow(boss, { name: "W", definition: def })).rejects.toThrow(/not on this team/);
    def.steps[0].assign = { to: "user", userId: "dev" };
    def.steps[0].forPackages = ["platinum"];
    await expect(saveWorkflow(boss, { name: "W", definition: def })).rejects.toThrow(/unknown package/);
    def.steps[0].forPackages = [];
    def.packages.push({ key: "platinum", label: "Platinum" });
    await saveWorkflow(boss, { name: "Renamed", definition: def });
    const after = await getWorkflowEditor(boss);
    expect(after.workflow?.name).toBe("Renamed");
    expect(after.workflow?.def.packages.map((p) => p.key)).toContain("platinum");
    expect(after.canAddStarter).toBe(false);
  });

  it("other industries get no starter but can build their own from blank", async () => {
    const WS2 = "00000000-0000-7000-8000-0000000000a2";
    await db().insert(workspaces).values({ id: WS2, name: "Plumbers", template: "small_business" });
    await db().insert(memberships).values({ workspaceId: WS2, userId: "boss", role: "owner" });
    const other: Ctx = { ...boss, workspace: { ...ws, id: WS2 } };
    expect((await getWorkflowEditor(other)).workflow).toBeNull();
    await createBlankWorkflow(other);
    const { workflow } = await getWorkflowEditor(other);
    expect(workflow?.def.steps.map((x) => x.key)).toEqual(["first_step"]);
    // Evergreen's workflow is untouched.
    expect((await getWorkflowEditor(boss)).workflow?.name).toBe("Renamed");
  });
});
