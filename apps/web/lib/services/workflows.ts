import "server-only";
import { and, asc, desc, eq, inArray, isNull, ne } from "drizzle-orm";
import { uuidv7 } from "uuidv7";
import { contacts, tasks, workflowRunSteps, workflowRuns, workflowTemplates, workspaces } from "@grove/db";
import {
  assigneeFor,
  blankWorkflow,
  idInput,
  initialStatuses,
  mergeStarter,
  planAdvance,
  reselect,
  saveWorkflowInput,
  selectionFor,
  stepApplies,
  starterWorkflows,
  stepDue,
  waitingOn,
  workflowDef,
  workflowSettingsInput,
  type EffectActivity,
  type NewTask,
  type StageDef,
  type StepStatus,
  type WorkflowDef,
} from "@grove/core";
import { db } from "../db";
import { canSeeAll, requireRole, type Ctx } from "./ctx";
import { applyEffects } from "./effects";
import { makeUndo, snapshot, type UndoPlan } from "./undo";
import { loadMembers } from "./workspace";

// Fulfillment workflows: demo, onboarding, build, review, launch. The rules live in @grove/core (workflow.ts);
// this file loads and writes. Ready steps become ordinary tasks, so Today, Tasks and the phone app need nothing new.

type StepRow = typeof workflowRunSteps.$inferSelect;
type ContactRow = typeof contacts.$inferSelect;
type BatchItem = Parameters<ReturnType<typeof db>["batch"]>[0][number];
export type WorkflowUndo = NonNullable<UndoPlan["workflow"]>;

/** Gives a workspace its industry's starter workflows the first time they are needed. Safe to call repeatedly. */
async function ensureTemplates(ctx: Ctx) {
  const [ws] = await db().select({ template: workspaces.template }).from(workspaces).where(eq(workspaces.id, ctx.workspace.id));
  const starters = starterWorkflows[ws?.template ?? ""] ?? [];
  if (!starters.length) return;
  await db()
    .insert(workflowTemplates)
    .values(starters.map((s) => ({ workspaceId: ctx.workspace.id, key: s.key, name: s.name, definition: s.def })))
    .onConflictDoNothing();
}

/** The workspace's workflow, or null when its industry has none. */
export async function loadTemplate(ctx: Ctx) {
  await ensureTemplates(ctx);
  const [t] = await db()
    .select()
    .from(workflowTemplates)
    .where(and(eq(workflowTemplates.workspaceId, ctx.workspace.id), isNull(workflowTemplates.deletedAt)))
    .orderBy(asc(workflowTemplates.createdAt))
    .limit(1);
  return t ? { ...t, def: workflowDef.parse(t.definition) } : null;
}

async function activeRun(ctx: Ctx, contactId: string) {
  const [r] = await db()
    .select()
    .from(workflowRuns)
    .where(and(eq(workflowRuns.workspaceId, ctx.workspace.id), eq(workflowRuns.contactId, contactId), eq(workflowRuns.status, "active"), isNull(workflowRuns.deletedAt)));
  return r ?? null;
}

async function runSteps(runId: string) {
  return db().select().from(workflowRunSteps).where(eq(workflowRunSteps.runId, runId));
}

const statusMap = (rows: Pick<StepRow, "stepKey" | "status">[]) => Object.fromEntries(rows.map((r) => [r.stepKey, r.status])) as Record<string, StepStatus>;

const stepSnapshot = (r: StepRow) => ({ key: r.stepKey, status: r.status, taskId: r.taskId, url: r.url, completedBy: r.completedBy, completedAt: r.completedAt?.toISOString() ?? null });

interface Advance {
  createTasks: NewTask[];
  activities: EffectActivity[];
  /** Step rows to write after the tasks exist. */
  after: BatchItem[];
  runPatch: Partial<typeof workflowRuns.$inferInsert>;
  readyKeys: string[];
  complete: boolean;
}

/** Turns newly ready steps into tasks and records phase and run completion. `statuses` is the state after the change. */
function advance(ctx: Ctx, run: { id: string; startedBy: string | null }, def: WorkflowDef, statuses: Record<string, StepStatus>, signed: boolean, contact: ContactRow, before?: Record<string, StepStatus>): Advance {
  const plan = planAdvance(def, statuses, signed, before);
  const out: Advance = { createTasks: [], activities: [], after: [], runPatch: {}, readyKeys: plan.ready, complete: false };
  for (const key of plan.ready) {
    const step = def.steps.find((s) => s.key === key)!;
    const who = assigneeFor(step, contact.ownerId, run.startedBy ?? ctx.userId);
    const id = uuidv7();
    out.createTasks.push({
      id,
      kind: "manual",
      channel: null,
      title: step.title,
      note: step.requiresUrl ? `Finish with the ${step.requiresUrl === "live" ? "live site" : "demo"} link.` : null,
      dueDate: stepDue(step, ctx.today),
      cadenceStepId: null,
      ownerId: who.ownerId,
      followsOwner: who.followsOwner,
      workflowRunId: run.id,
      workflowStepKey: key,
    });
    statuses[key] = "ready";
    out.after.push(db().update(workflowRunSteps).set({ status: "ready", taskId: id }).where(and(eq(workflowRunSteps.runId, run.id), eq(workflowRunSteps.stepKey, key))));
  }
  for (const p of plan.phasesDone) {
    const phase = def.phases.find((x) => x.key === p);
    if (phase?.doneAction) out.activities.push({ type: "system", action: phase.doneAction, body: `${phase.label} finished` });
  }
  if (plan.complete && plan.ready.length === 0) {
    out.complete = true;
    out.runPatch = { status: "completed", completedAt: new Date() };
    out.activities.push({ type: "system", body: "Fulfillment workflow finished" });
  }
  return out;
}

async function visibleContact(ctx: Ctx, contactId: string) {
  const [c] = await db()
    .select()
    .from(contacts)
    .where(and(eq(contacts.id, contactId), eq(contacts.workspaceId, ctx.workspace.id), isNull(contacts.deletedAt), canSeeAll(ctx) ? undefined : eq(contacts.ownerId, ctx.userId)));
  if (!c) throw new Error("That business was not found.");
  return c;
}

/** Starts a run for a business. Shared by Request demo and by a business becoming a client with no run yet. */
async function startRun(ctx: Ctx, contact: ContactRow, via: "demo" | "signed") {
  const tpl = await loadTemplate(ctx);
  if (!tpl) return null;
  const runId = uuidv7();
  const statuses = initialStatuses(tpl.def, via, selectionFor(tpl.def, contact));
  const signed = via === "signed";
  const adv = advance(ctx, { id: runId, startedBy: ctx.userId }, tpl.def, { ...statuses }, signed, contact);
  const extra: BatchItem[] = [
    db().insert(workflowRuns).values({ id: runId, workspaceId: ctx.workspace.id, contactId: contact.id, templateId: tpl.id, definition: tpl.def, startedVia: via, startedBy: ctx.userId, signedAt: signed ? new Date() : null, ...adv.runPatch }),
    db().insert(workflowRunSteps).values(tpl.def.steps.map((s) => ({ workspaceId: ctx.workspace.id, runId, stepKey: s.key, status: statuses[s.key] }))),
  ];
  return { runId, adv, extra };
}

/** Request demo on a business: starts its workflow, which gives whoever builds demos a task. */
export async function requestDemo(ctx: Ctx, raw: unknown) {
  const { id } = idInput.parse(raw);
  const c = await visibleContact(ctx, id);
  if (await activeRun(ctx, c.id)) throw new Error("This business already has a workflow running.");
  const started = await startRun(ctx, c, "demo");
  if (!started) throw new Error("This workspace has no workflow set up.");
  const { runId, adv, extra } = started;
  const applied = await applyEffects(
    ctx,
    c.id,
    { createTasks: adv.createTasks, cancelTaskIds: [], contactPatch: {}, activities: [{ type: "system", action: "demo.requested", body: "Demo requested" }, ...adv.activities], message: "" },
    extra,
    adv.after,
  ).catch((e) => {
    // The one-active-run index stops a second run from a double tap.
    if (String(e).includes("workflow_runs_one_active")) throw new Error("This business already has a workflow running.");
    throw e;
  });
  return {
    message: "Demo requested. It is on the builder's list.",
    undo: makeUndo(ctx, { contactId: c.id, before: snapshot(c), after: applied.at.toISOString(), createdTaskIds: applied.createdTaskIds, activityIds: applied.activityIds, workflow: { runId, deleteRun: true, steps: [] } }),
  };
}

/**
 * Called after a stage change. Moving into a won stage marks the client signed: an active run moves on to
 * onboarding, and a business with no workflow yet starts one (skipping the demo steps). Returns what to write
 * and how to undo it, or null when nothing changes.
 */
export async function onSigned(ctx: Ctx, contact: ContactRow, from: StageDef, to: StageDef) {
  if (to.group !== "won" || from.group === "won") return null;
  const run = await activeRun(ctx, contact.id);
  if (!run) {
    // Only start a fresh run if this business never finished one, so a returning client is not onboarded twice.
    const [past] = await db().select({ id: workflowRuns.id }).from(workflowRuns).where(and(eq(workflowRuns.contactId, contact.id), eq(workflowRuns.status, "completed"), isNull(workflowRuns.deletedAt))).limit(1);
    if (past) return null;
    const started = await startRun(ctx, contact, "signed");
    if (!started) return null;
    return { adv: started.adv, extra: started.extra, undo: { runId: started.runId, deleteRun: true, steps: [] } satisfies WorkflowUndo };
  }
  if (run.signedAt) return null;
  const def = workflowDef.parse(run.definition);
  const rows = await runSteps(run.id);
  const statuses = statusMap(rows);
  const adv = advance(ctx, run, def, { ...statuses }, true, contact, statuses);
  const touched = rows.filter((r) => adv.readyKeys.includes(r.stepKey));
  return {
    adv,
    extra: [db().update(workflowRuns).set({ signedAt: new Date(), ...adv.runPatch }).where(eq(workflowRuns.id, run.id))] as BatchItem[],
    undo: { runId: run.id, deleteRun: false, signedAt: null, status: run.status, steps: touched.map(stepSnapshot) } satisfies WorkflowUndo,
  };
}

/**
 * Finishing a workflow task. Checks the link before anything is written, then returns the writes that mark the
 * step done and open the next steps. Called by completeTask after it claims the task.
 */
export async function prepareStepDone(ctx: Ctx, task: { id: string; workflowRunId: string | null; workflowStepKey: string | null }, contact: ContactRow, url: string | undefined) {
  if (!task.workflowRunId || !task.workflowStepKey) return null;
  const [run] = await db().select().from(workflowRuns).where(and(eq(workflowRuns.id, task.workflowRunId), eq(workflowRuns.workspaceId, ctx.workspace.id)));
  if (!run || run.status !== "active") return null;
  const def = workflowDef.parse(run.definition);
  const step = def.steps.find((s) => s.key === task.workflowStepKey);
  if (!step) return null;
  const link = url?.trim();
  if (step.requiresUrl && !link) throw new Error(step.requiresUrl === "live" ? "Add the live site link to finish this." : "Add the demo link to finish this.");
  const rows = await runSteps(run.id);
  const before = statusMap(rows);
  const now = { ...before, [step.key]: "done" as const };
  const adv = advance(ctx, run, def, { ...now }, Boolean(run.signedAt), contact, before);
  const doneRow = rows.find((r) => r.stepKey === step.key)!;
  const touched = rows.filter((r) => r.stepKey === step.key || adv.readyKeys.includes(r.stepKey));

  const activities: EffectActivity[] = [];
  if (step.action) activities.push({ type: "system", action: step.action, body: link ? `${step.title}: ${link}` : step.title });
  activities.push(...adv.activities);

  const contactPatch: Partial<typeof contacts.$inferInsert> = {};
  if (step.requiresUrl === "live" && link) {
    contactPatch.siteUrl = link;
    if (!contact.launchDate) contactPatch.launchDate = ctx.today;
  }
  const extra: BatchItem[] = [
    db()
      .update(workflowRunSteps)
      .set({ status: "done", url: link || null, completedBy: ctx.automated ? null : ctx.userId, completedAt: new Date() })
      .where(eq(workflowRunSteps.id, doneRow.id)),
  ];
  if (Object.keys(adv.runPatch).length) extra.push(db().update(workflowRuns).set(adv.runPatch).where(eq(workflowRuns.id, run.id)));
  if (Object.keys(contactPatch).length) extra.push(db().update(contacts).set(contactPatch).where(and(eq(contacts.id, contact.id), eq(contacts.workspaceId, ctx.workspace.id))));
  return {
    adv: { ...adv, activities },
    extra,
    undo: { runId: run.id, deleteRun: false, status: run.status, steps: touched.map(stepSnapshot) } satisfies WorkflowUndo,
    message: adv.complete ? "Done. Workflow finished." : adv.readyKeys.length ? `Done. Next: ${adv.readyKeys.map((k) => def.steps.find((s) => s.key === k)!.title).join(", ")}.` : "Done.",
  };
}

/** Stops a run. Open workflow tasks are removed; finished ones stay as history. Owners and managers only. */
export async function cancelRun(ctx: Ctx, raw: unknown) {
  requireRole(ctx, ["owner", "manager"]);
  const { id } = idInput.parse(raw);
  const [run] = await db().select().from(workflowRuns).where(and(eq(workflowRuns.id, id), eq(workflowRuns.workspaceId, ctx.workspace.id), isNull(workflowRuns.deletedAt)));
  if (!run || run.status !== "active") throw new Error("That workflow is not running.");
  const now = new Date();
  const d = db();
  await d.batch([
    d.update(workflowRuns).set({ status: "cancelled" }).where(eq(workflowRuns.id, run.id)),
    d.update(tasks).set({ deletedAt: now }).where(and(eq(tasks.workspaceId, ctx.workspace.id), eq(tasks.workflowRunId, run.id), isNull(tasks.doneAt), isNull(tasks.deletedAt))),
  ]);
  return { message: "Workflow stopped." };
}

/** The workflow panel on a business page: the active run, or the latest one. */
export async function getRunView(ctx: Ctx, contactId: string) {
  const tpl = await loadTemplate(ctx);
  const [run] = await db()
    .select()
    .from(workflowRuns)
    .where(and(eq(workflowRuns.workspaceId, ctx.workspace.id), eq(workflowRuns.contactId, contactId), isNull(workflowRuns.deletedAt), ne(workflowRuns.status, "cancelled")))
    .orderBy(desc(workflowRuns.createdAt))
    .limit(1);
  const addOns = tpl?.def.addOns ?? [];
  if (!run) return { available: Boolean(tpl), run: null, addOns };
  const def = workflowDef.parse(run.definition);
  const rows = await runSteps(run.id);
  const statuses = statusMap(rows);
  const taskIds = rows.map((r) => r.taskId).filter((x): x is string => Boolean(x));
  const taskRows = taskIds.length
    ? await db().select({ id: tasks.id, ownerId: tasks.ownerId, dueDate: tasks.dueDate, doneAt: tasks.doneAt, deletedAt: tasks.deletedAt, blockedReason: tasks.blockedReason, completedBy: tasks.completedBy }).from(tasks).where(inArray(tasks.id, taskIds))
    : [];
  const signed = Boolean(run.signedAt);
  const contactSel = (await db().select({ tier: contacts.tier, addOns: contacts.addOns }).from(contacts).where(eq(contacts.id, contactId)))[0];
  const sel = selectionFor(def, contactSel ?? { tier: null, addOns: [] });
  return {
    available: true,
    addOns,
    run: {
      id: run.id,
      status: run.status,
      signed,
      packageLabel: def.packages.find((p) => p.key === sel.packageKey)?.label ?? null,
      addOnLabels: def.addOns.filter((a) => sel.addOns.includes(a.key)).map((a) => a.label),
      phases: def.phases.map((p) => ({
        key: p.key,
        label: p.label,
        steps: def.steps
          .filter((s) => s.phase === p.key)
          .map((s) => {
            const r = rows.find((x) => x.stepKey === s.key);
            const t = taskRows.find((x) => x.id === r?.taskId);
            return {
              key: s.key,
              title: s.title,
              status: statuses[s.key] ?? "waiting",
              url: r?.url ?? null,
              taskId: t && !t.deletedAt ? t.id : null,
              ownerId: t?.ownerId ?? null,
              dueDate: t?.dueDate ?? null,
              blockedReason: t?.blockedReason ?? null,
              completedBy: r?.completedBy ?? null,
              waitingOn: statuses[s.key] === "waiting" ? waitingOn(def, s.key, statuses, signed) : [],
              followsOwner: s.assign.to === "owner",
              requiresUrl: s.requiresUrl ?? null,
              notInPackage: statuses[s.key] === "skipped" && !stepApplies(s, sel),
            };
          }),
      })),
    },
  };
}

// ---------- settings ----------

/** Steps with who does them and how long they get, for the Workflow settings page. */
export async function getWorkflowSettings(ctx: Ctx) {
  const tpl = await loadTemplate(ctx);
  if (!tpl) return null;
  return { id: tpl.id, name: tpl.name, phases: tpl.def.phases, steps: tpl.def.steps };
}

/** Changes who does each step and how many days it gets. New runs use it; runs in progress keep their copy. */
export async function saveWorkflowSettings(ctx: Ctx, raw: unknown) {
  requireRole(ctx, ["owner", "manager"]);
  const input = workflowSettingsInput.parse(raw);
  const tpl = await loadTemplate(ctx);
  if (!tpl) throw new Error("This workspace has no workflow set up.");
  const members = new Set((await loadMembers(ctx.workspace.id)).map((m) => m.id));
  const def: WorkflowDef = structuredClone(tpl.def);
  for (const change of input.steps) {
    const step = def.steps.find((s) => s.key === change.key);
    if (!step) throw new Error("That step is not in this workflow.");
    if (change.userId && !members.has(change.userId)) throw new Error("That person is not on this team.");
    // "user" with no one picked means whoever starts the run.
    step.assign = change.to === "owner" ? { to: "owner", userId: null } : { to: "user", userId: change.userId };
    step.dueDays = change.dueDays;
  }
  const valid = workflowDef.parse(def);
  await db().update(workflowTemplates).set({ definition: valid }).where(and(eq(workflowTemplates.id, tpl.id), eq(workflowTemplates.workspaceId, ctx.workspace.id)));
  return { message: "Workflow saved. New workflows use it; ones already running keep their steps." };
}

/**
 * A business's package or add-ons changed while its workflow runs. Steps that now apply are added (as tasks when
 * ready); open steps that no longer apply are skipped and their tasks removed. Finished steps never change.
 * Returns a note for the save message, or null when nothing changed.
 */
export async function onSelectionChanged(ctx: Ctx, contact: ContactRow) {
  const run = await activeRun(ctx, contact.id);
  if (!run) return null;
  const def = workflowDef.parse(run.definition);
  const rows = await runSteps(run.id);
  const before = statusMap(rows);
  const r = reselect(def, before, run.startedVia, selectionFor(def, contact));
  if (!r.restored.length && !r.dropped.length) return null;
  const now = new Date();
  const extra: BatchItem[] = [];
  for (const key of r.dropped) {
    const row = rows.find((x) => x.stepKey === key);
    if (row?.taskId) extra.push(db().update(tasks).set({ deletedAt: now }).where(and(eq(tasks.id, row.taskId), eq(tasks.workspaceId, ctx.workspace.id), isNull(tasks.doneAt))));
    extra.push(db().update(workflowRunSteps).set({ status: "skipped", taskId: null }).where(and(eq(workflowRunSteps.runId, run.id), eq(workflowRunSteps.stepKey, key))));
  }
  for (const key of r.restored) extra.push(db().update(workflowRunSteps).set({ status: "waiting" }).where(and(eq(workflowRunSteps.runId, run.id), eq(workflowRunSteps.stepKey, key))));
  const adv = advance(ctx, run, def, { ...r.statuses }, Boolean(run.signedAt), contact, before);
  if (Object.keys(adv.runPatch).length) extra.push(db().update(workflowRuns).set(adv.runPatch).where(eq(workflowRuns.id, run.id)));
  await applyEffects(
    ctx,
    contact.id,
    { createTasks: adv.createTasks, cancelTaskIds: [], contactPatch: {}, activities: [{ type: "system", body: "Workflow updated for the package and add-ons" }, ...adv.activities], message: "" },
    extra,
    adv.after,
  );
  return r.dropped.length && r.restored.length ? "Workflow steps added and removed." : r.restored.length ? "Workflow steps added." : "Workflow steps removed.";
}

// ---------- editor ----------

/** The workflow for the editor, and whether the industry starter has anything this workflow lacks. */
export async function getWorkflowEditor(ctx: Ctx) {
  const tpl = await loadTemplate(ctx);
  const [ws] = await db().select({ template: workspaces.template }).from(workspaces).where(eq(workspaces.id, ctx.workspace.id));
  const starter = (starterWorkflows[ws?.template ?? ""] ?? [])[0];
  if (!tpl) return { workflow: null, canAddStarter: false };
  const merged = starter ? mergeStarter(tpl.def, starter.def) : tpl.def;
  const canAddStarter = merged.steps.length + merged.packages.length + merged.addOns.length > tpl.def.steps.length + tpl.def.packages.length + tpl.def.addOns.length;
  return { workflow: { id: tpl.id, name: tpl.name, def: tpl.def }, canAddStarter };
}

async function checkPeople(ctx: Ctx, def: WorkflowDef) {
  const members = new Set((await loadMembers(ctx.workspace.id)).map((m) => m.id));
  for (const s of def.steps) if (s.assign.userId && !members.has(s.assign.userId)) throw new Error(`"${s.title}" is given to someone who is not on this team.`);
}

/** Saves the whole workflow from the editor, or creates one. New runs use it; runs in progress keep their copy. */
export async function saveWorkflow(ctx: Ctx, raw: unknown) {
  requireRole(ctx, ["owner", "manager"]);
  const { name, definition } = saveWorkflowInput.parse(raw);
  await checkPeople(ctx, definition);
  const tpl = await loadTemplate(ctx);
  if (tpl) {
    await db().update(workflowTemplates).set({ name, definition }).where(and(eq(workflowTemplates.id, tpl.id), eq(workflowTemplates.workspaceId, ctx.workspace.id)));
  } else {
    await db().insert(workflowTemplates).values({ workspaceId: ctx.workspace.id, key: "main", name, definition });
  }
  return { message: "Workflow saved. New workflows use it; ones already running keep their steps." };
}

/** Starts a workspace with no workflow on a blank one, so any industry can use workflows. */
export async function createBlankWorkflow(ctx: Ctx) {
  requireRole(ctx, ["owner", "manager"]);
  if (await loadTemplate(ctx)) return { message: "This workspace already has a workflow." };
  await db().insert(workflowTemplates).values({ workspaceId: ctx.workspace.id, key: "main", name: "Workflow", definition: blankWorkflow }).onConflictDoNothing();
  return { message: "Workflow created. Add your steps." };
}

/** Adds the industry starter's packages, add-ons and steps this workflow is missing. Nothing existing changes. */
export async function addStarterSteps(ctx: Ctx) {
  requireRole(ctx, ["owner", "manager"]);
  const tpl = await loadTemplate(ctx);
  const [ws] = await db().select({ template: workspaces.template }).from(workspaces).where(eq(workspaces.id, ctx.workspace.id));
  const starter = (starterWorkflows[ws?.template ?? ""] ?? [])[0];
  if (!tpl || !starter) throw new Error("There is no starter workflow for this workspace.");
  await db().update(workflowTemplates).set({ definition: mergeStarter(tpl.def, starter.def) }).where(eq(workflowTemplates.id, tpl.id));
  return { message: "Starter packages, add-ons and steps added." };
}
