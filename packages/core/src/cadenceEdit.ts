// Editing a workspace's follow-up cadence. Pure: compares saved steps with the new list.
import { z } from "zod";
import type { CadenceStepDef, Channel } from "./types";

export const CHANNEL_ORDER: Channel[] = ["call", "text", "email"];
export const MAX_CADENCE_STEPS = 20;

const stepInput = z.object({
  day: z.coerce.number().int().min(1, "Days start at 1.").max(365, "Keep each step within 365 days."),
  channel: z.enum(["email", "call", "text"]),
});

export const saveCadenceInput = z.object({
  steps: z
    .array(stepInput)
    .min(1, "Keep at least one follow-up step.")
    .max(MAX_CADENCE_STEPS, `Up to ${MAX_CADENCE_STEPS} steps.`)
    .refine((list) => new Set(list.map((s) => `${s.day}:${s.channel}`)).size === list.length, "Each day can use a channel only once."),
});
export type SaveCadenceInput = z.infer<typeof saveCadenceInput>;

export const saveStageTimingInput = z.object({
  stages: z
    .array(
      z.object({
        id: z.string().uuid(),
        checkinDays: z.coerce.number().int().min(7).max(365).optional(),
        resurfaceDays: z.coerce.number().int().min(7).max(730).optional(),
      }),
    )
    .max(30),
});

/** Steps in run order: by day, then call, text, email on the same day. */
export function orderSteps<T extends { day: number; channel: Channel }>(steps: T[]): T[] {
  return [...steps].sort((a, b) => a.day - b.day || CHANNEL_ORDER.indexOf(a.channel) - CHANNEL_ORDER.indexOf(b.channel));
}

export interface CadencePlan {
  keep: { id: string; position: number }[];
  insert: { day: number; channel: Channel; position: number }[];
  remove: string[];
}

/**
 * Works out the writes to turn the saved steps into the new list. A step with the same
 * day and channel keeps its id, so leads part way through the cadence are not disturbed.
 */
export function planCadence(existing: CadenceStepDef[], desired: { day: number; channel: Channel }[]): CadencePlan {
  const byKey = new Map(existing.map((s) => [`${s.day}:${s.channel}`, s]));
  const plan: CadencePlan = { keep: [], insert: [], remove: [] };
  const used = new Set<string>();
  orderSteps(desired).forEach((d, position) => {
    const hit = byKey.get(`${d.day}:${d.channel}`);
    if (hit && !used.has(hit.id)) {
      used.add(hit.id);
      plan.keep.push({ id: hit.id, position });
    } else {
      plan.insert.push({ day: d.day, channel: d.channel, position });
    }
  });
  plan.remove = existing.filter((s) => !used.has(s.id)).map((s) => s.id);
  return plan;
}

/** "Day 1 call, Day 3 text" style summary for the screen. */
export function describeCadence(steps: { day: number; channel: Channel }[]): string {
  return orderSteps(steps).map((s) => `Day ${s.day} ${s.channel}`).join(", ");
}
