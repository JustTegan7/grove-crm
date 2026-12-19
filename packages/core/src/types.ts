import type { Ymd } from "./dates";

export type Channel = "email" | "call" | "text";
export type StageGroup = "active" | "won" | "parked";
export type CadenceBehavior = "start" | "stop" | "none";
export type TaskKind = "followup" | "decide" | "manual" | "client" | "resurface";
export type Role = "owner" | "manager" | "salesperson";
export const TIERS = ["Ultra-Lite", "Basic", "Growth", "Elite"] as const;
export type Tier = (typeof TIERS)[number];

export interface StageDef {
  id: string;
  key: string;
  label: string;
  position: number;
  color: string;
  group: StageGroup;
  cadenceBehavior: CadenceBehavior;
  checkinDays: number | null;
  resurfaceDays: number | null;
  clearsTasks: boolean;
  isDefaultNew: boolean;
}

export interface CadenceStepDef {
  id: string;
  /** Day number in the cadence. Day 1 is the day the lead was added. */
  day: number;
  channel: Channel;
  position: number;
}

export interface ContactState {
  id: string;
  ownerId: string;
  stageId: string;
  cadenceActive: boolean;
  /** Step ids already completed in the current cadence run. */
  cadenceDone: string[];
  /** Day 1 of the current cadence run. */
  cadenceStartedOn: Ymd | null;
  /** Days between client check-ins, overrides the stage default. */
  checkinFrequencyDays: number | null;
}

export interface OpenTask {
  id: string;
  kind: TaskKind;
  cadenceStepId: string | null;
  dueDate: Ymd;
  /** Day of the task's cadence step, kept even if a manager later removed that step. */
  stepDay?: number | null;
}

export interface NewTask {
  kind: TaskKind;
  channel: Channel | null;
  title: string;
  dueDate: Ymd;
  cadenceStepId: string | null;
  ownerId: string;
  /** Optional extras for workflow tasks. The id is set when a step row must point at the task in the same write. */
  id?: string;
  note?: string | null;
  followsOwner?: boolean;
  workflowRunId?: string;
  workflowStepKey?: string;
}

export interface EffectActivity {
  type: "stage" | "system" | "reply" | "email" | "note" | "call" | "text";
  body: string;
  /** Key from ACTIVITY_ACTIONS (activity.ts). Optional for plain system notes. */
  action?: string;
  /** Defaults to the caller: "automated" when Grove acted on its own, otherwise "human". */
  origin?: "human" | "automated";
  taskId?: string;
  dedupeKey?: string;
  /** Defaults to true. False keeps report-only events off the business timeline. */
  onTimeline?: boolean;
}

export interface Effects {
  createTasks: NewTask[];
  cancelTaskIds: string[];
  contactPatch: Partial<Omit<ContactState, "id" | "ownerId">>;
  activities: EffectActivity[];
  /** Plain-language note for the UI toast. */
  message: string;
}
