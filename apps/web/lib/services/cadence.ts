import "server-only";
import { and, eq, inArray, isNull } from "drizzle-orm";
import { cadenceSteps, pipelineStages } from "@grove/db";
import { describeCadence, planCadence, saveCadenceInput, saveStageTimingInput } from "@grove/core";
import { db } from "../db";
import { requireRole, type Ctx } from "./ctx";
import { loadStages, loadSteps } from "./workspace";

/** Steps plus the stage timings a manager can tune: client check-ins and recycle resurfacing. */
export async function getCadenceSettings(ctx: Ctx) {
  requireRole(ctx, ["owner", "manager"]);
  const [steps, stages] = await Promise.all([loadSteps(ctx.workspace.id), loadStages(ctx.workspace.id)]);
  return {
    steps: steps.map((s) => ({ day: s.day, channel: s.channel })),
    checkins: stages.filter((s) => s.checkinDays != null).map((s) => ({ id: s.id, label: s.label, color: s.color, days: s.checkinDays! })),
    resurface: stages.filter((s) => s.resurfaceDays != null).map((s) => ({ id: s.id, label: s.label, color: s.color, days: s.resurfaceDays! })),
  };
}

/**
 * Replaces the workspace's follow-up steps. Matching steps keep their ids and open tasks
 * already scheduled stay as they are; new steps apply from each lead's next follow-up.
 */
export async function saveCadence(ctx: Ctx, raw: unknown) {
  requireRole(ctx, ["owner", "manager"]);
  const { steps } = saveCadenceInput.parse(raw);
  const existing = await loadSteps(ctx.workspace.id);
  const plan = planCadence(existing, steps);
  const ws = ctx.workspace.id;
  const now = new Date();
  const writes = [
    ...plan.keep.map((k) =>
      db().update(cadenceSteps).set({ position: k.position, updatedAt: now }).where(and(eq(cadenceSteps.id, k.id), eq(cadenceSteps.workspaceId, ws))),
    ),
    ...(plan.remove.length
      ? [db().update(cadenceSteps).set({ deletedAt: now, updatedAt: now }).where(and(inArray(cadenceSteps.id, plan.remove), eq(cadenceSteps.workspaceId, ws), isNull(cadenceSteps.deletedAt)))]
      : []),
    ...(plan.insert.length ? [db().insert(cadenceSteps).values(plan.insert.map((i) => ({ workspaceId: ws, ...i })))] : []),
  ];
  if (writes.length) await db().batch(writes as [(typeof writes)[number], ...(typeof writes)[number][]]);
  return { message: `Cadence saved: ${describeCadence(steps)}.` };
}

/** Days between client check-ins and before a recycled lead comes back, for stages that use them. */
export async function saveStageTiming(ctx: Ctx, raw: unknown) {
  requireRole(ctx, ["owner", "manager"]);
  const { stages: input } = saveStageTimingInput.parse(raw);
  const stages = await loadStages(ctx.workspace.id);
  const writes = input.flatMap((i) => {
    const s = stages.find((x) => x.id === i.id);
    if (!s) return [];
    const patch: { checkinDays?: number; resurfaceDays?: number } = {};
    // Only tune timings a stage already uses, so turning a stage's behavior on stays a deliberate setup choice.
    if (i.checkinDays != null && s.checkinDays != null) patch.checkinDays = i.checkinDays;
    if (i.resurfaceDays != null && s.resurfaceDays != null) patch.resurfaceDays = i.resurfaceDays;
    if (!Object.keys(patch).length) return [];
    return [db().update(pipelineStages).set({ ...patch, updatedAt: new Date() }).where(and(eq(pipelineStages.id, s.id), eq(pipelineStages.workspaceId, ctx.workspace.id)))];
  });
  if (writes.length) await db().batch(writes as [(typeof writes)[number], ...(typeof writes)[number][]]);
  return { message: "Timing saved. It applies to the next check-in or recycle." };
}
