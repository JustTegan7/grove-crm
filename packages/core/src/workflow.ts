import { z } from "zod";
import { addDays } from "./dates";

/**
 * Fulfillment workflows. A workflow is a list of steps with dependencies, stored per workspace as data. A run is
 * one business going through it. Steps become tasks when they are ready: their trigger has happened (the run
 * started, or the client signed) and every step they depend on is done or skipped. Nothing here names a
 * business, a person or a price; the starter template is just data a workspace can change.
 */

export const STEP_ACTIONS = ["demo.completed", "client.onboarded", "site.launched"] as const;

const key = z.string().regex(/^[a-z0-9_]{1,40}$/, "Keys use lowercase letters, numbers and _.");

export const workflowStep = z.object({
  key,
  title: z.string().trim().min(1).max(200),
  phase: key,
  /** "start": ready as soon as the run starts. "signed": waits for the business to become a client. */
  trigger: z.enum(["start", "signed"]),
  dependsOn: z.array(key).max(20).default([]),
  /** "owner": whoever owns the business, and moves with it. "user": a set person (falls back to whoever started the run). */
  assign: z.object({ to: z.enum(["owner", "user"]), userId: z.string().min(1).max(100).nullable().default(null) }),
  dueDays: z.number().int().min(0).max(365).default(2),
  /** Finishing needs a link: a demo link is kept on the step, a live link also becomes the business's live site. */
  requiresUrl: z.enum(["demo", "live"]).optional(),
  /** An activity recorded, for the person who finished it, when this step is done. */
  action: z.enum(STEP_ACTIONS).optional(),
  /** Only for businesses on one of these packages (keys from the workflow's packages). Empty means every package. */
  forPackages: z.array(key).max(20).default([]),
  /** Only for businesses with at least one of these add-ons. Empty means no add-on is needed. */
  forAddOns: z.array(key).max(20).default([]),
});
export type WorkflowStep = z.infer<typeof workflowStep>;

export const workflowPhase = z.object({
  key,
  label: z.string().trim().min(1).max(80),
  /** Recorded when every step in the phase is finished. */
  doneAction: z.enum(STEP_ACTIONS).optional(),
});

/** Something a business can buy. A package is matched to a business by its tier, by label, ignoring case. */
export const workflowOption = z.object({ key, label: z.string().trim().min(1).max(60) });

export const workflowDef = z
  .object({
    phases: z.array(workflowPhase).min(1).max(20),
    steps: z.array(workflowStep).min(1).max(60),
    packages: z.array(workflowOption).max(20).default([]),
    addOns: z.array(workflowOption).max(40).default([]),
  })
  .superRefine((d, ctx) => {
    const pk = new Set(d.packages.map((p) => p.key));
    const ak = new Set(d.addOns.map((a) => a.key));
    if (pk.size !== d.packages.length || ak.size !== d.addOns.length) ctx.addIssue({ code: "custom", message: "Each package and add-on needs its own key." });
    for (const s of d.steps) {
      if (s.forPackages.some((p) => !pk.has(p))) ctx.addIssue({ code: "custom", message: `Step ${s.key} names an unknown package.` });
      if (s.forAddOns.some((a) => !ak.has(a))) ctx.addIssue({ code: "custom", message: `Step ${s.key} names an unknown add-on.` });
    }
    const keys = new Set<string>();
    for (const s of d.steps) {
      if (keys.has(s.key)) ctx.addIssue({ code: "custom", message: `Step ${s.key} is listed twice.` });
      keys.add(s.key);
    }
    const phases = new Set(d.phases.map((p) => p.key));
    for (const s of d.steps) {
      if (!phases.has(s.phase)) ctx.addIssue({ code: "custom", message: `Step ${s.key} is in an unknown phase.` });
      for (const dep of s.dependsOn) if (!keys.has(dep)) ctx.addIssue({ code: "custom", message: `Step ${s.key} waits on an unknown step.` });
    }
    if (findCycle(d.steps)) ctx.addIssue({ code: "custom", message: "Steps wait on each other in a loop." });
  });
export type WorkflowDef = z.infer<typeof workflowDef>;

function findCycle(steps: { key: string; dependsOn: string[] }[]): boolean {
  const deps = new Map(steps.map((s) => [s.key, s.dependsOn]));
  const state = new Map<string, 1 | 2>();
  const visit = (k: string): boolean => {
    if (state.get(k) === 2) return false;
    if (state.get(k) === 1) return true;
    state.set(k, 1);
    for (const d of deps.get(k) ?? []) if (visit(d)) return true;
    state.set(k, 2);
    return false;
  };
  return steps.some((s) => visit(s.key));
}

export type StepStatus = "waiting" | "ready" | "done" | "skipped";

/** What a business bought: a package key (or none) and add-on keys. */
export interface Selection {
  packageKey: string | null;
  addOns: string[];
}

/** The package for a business: its tier matched to a package label, ignoring case and spaces. */
export function selectionFor(def: WorkflowDef, business: { tier: string | null; addOns: string[] }): Selection {
  const norm = (v: string) => v.toLowerCase().replace(/[\s_-]+/g, "");
  const pkg = business.tier ? def.packages.find((p) => norm(p.label) === norm(business.tier!) || p.key === business.tier) : undefined;
  const known = new Set(def.addOns.map((a) => a.key));
  return { packageKey: pkg?.key ?? null, addOns: business.addOns.filter((a) => known.has(a)) };
}

/**
 * Whether a step is part of this business's work. A package limit with no package chosen leaves the step in, so a
 * business is never missing work just because nobody set its package yet.
 */
export function stepApplies(step: Pick<WorkflowStep, "forPackages" | "forAddOns">, sel: Selection): boolean {
  const pkgOk = step.forPackages.length === 0 || sel.packageKey === null || step.forPackages.includes(sel.packageKey);
  const addOk = step.forAddOns.length === 0 || step.forAddOns.some((a) => sel.addOns.includes(a));
  return pkgOk && addOk;
}

const shouldSkip = (s: WorkflowStep, via: "demo" | "signed", sel: Selection) => (via === "signed" && s.trigger === "start") || !stepApplies(s, sel);

/** At start: demo steps are skipped when the client already signed, and steps outside their package or add-ons are skipped. */
export function initialStatuses(def: WorkflowDef, via: "demo" | "signed", sel: Selection = { packageKey: null, addOns: [] }): Record<string, StepStatus> {
  return Object.fromEntries(def.steps.map((s) => [s.key, shouldSkip(s, via, sel) ? "skipped" : "waiting"]));
}

/**
 * The package or add-ons changed during a run. Steps that now apply come back as waiting; open steps that no longer
 * apply are skipped (their tasks should be removed). Finished steps never change.
 */
export function reselect(def: WorkflowDef, statuses: Record<string, StepStatus>, via: "demo" | "signed", sel: Selection) {
  const next = { ...statuses };
  const restored: string[] = [];
  const dropped: string[] = [];
  for (const s of def.steps) {
    const cur = statuses[s.key] ?? "waiting";
    if (cur === "done") continue;
    const skip = shouldSkip(s, via, sel);
    if (skip && cur !== "skipped") {
      next[s.key] = "skipped";
      dropped.push(s.key);
    } else if (!skip && cur === "skipped") {
      next[s.key] = "waiting";
      restored.push(s.key);
    }
  }
  return { statuses: next, restored, dropped };
}

export interface AdvancePlan {
  /** Steps that become tasks now. */
  ready: string[];
  /** Phases finished by this change. */
  phasesDone: string[];
  /** Every step is done or skipped. */
  complete: boolean;
}

const finished = (s: StepStatus | undefined) => s === "done" || s === "skipped";

/** What changes after a start, a signing or a finished step. Pure: give it the statuses after the change. */
export function planAdvance(def: WorkflowDef, statuses: Record<string, StepStatus>, signed: boolean, before?: Record<string, StepStatus>): AdvancePlan {
  const ready = def.steps
    .filter((s) => (statuses[s.key] ?? "waiting") === "waiting")
    .filter((s) => (s.trigger === "start" || signed) && s.dependsOn.every((d) => finished(statuses[d])))
    .map((s) => s.key);
  const phaseDone = (st: Record<string, StepStatus>, phase: string) => {
    const steps = def.steps.filter((s) => s.phase === phase);
    return steps.length > 0 && steps.every((s) => finished(st[s.key])) && steps.some((s) => st[s.key] === "done");
  };
  const phasesDone = before ? def.phases.map((p) => p.key).filter((p) => phaseDone(statuses, p) && !phaseDone(before, p)) : [];
  return { ready, phasesDone, complete: def.steps.every((s) => finished(statuses[s.key])) };
}

/** Who a ready step goes to and whether it follows the business owner. */
export function assigneeFor(step: WorkflowStep, ownerId: string, starterId: string): { ownerId: string; followsOwner: boolean } {
  if (step.assign.to === "owner") return { ownerId, followsOwner: true };
  return { ownerId: step.assign.userId ?? starterId, followsOwner: false };
}

export const stepDue = (step: WorkflowStep, today: string) => addDays(today, step.dueDays);

/** Steps a given step is still waiting on, for "Waiting on ..." in the run view. */
export function waitingOn(def: WorkflowDef, stepKey: string, statuses: Record<string, StepStatus>, signed: boolean): string[] {
  const s = def.steps.find((x) => x.key === stepKey);
  if (!s) return [];
  const out = s.dependsOn.filter((d) => !finished(statuses[d])).map((d) => def.steps.find((x) => x.key === d)?.title ?? d);
  if (s.trigger === "signed" && !signed) out.unshift("the client signing");
  return out;
}

export const stepUrlInput = z.string().trim().url("Paste the full link, starting with https://").max(2000).refine((u) => /^https?:\/\//i.test(u), "Paste the full link, starting with https://");

export const workflowSettingsInput = z.object({
  steps: z
    .array(z.object({ key, to: z.enum(["owner", "user"]), userId: z.string().min(1).max(100).nullable(), dueDays: z.coerce.number().int().min(0).max(365) }))
    .max(60),
});

export const blockTaskInput = z.object({ id: z.string().uuid(), reason: z.string().trim().max(500).default("") });
export const reassignTaskInput = z.object({ id: z.string().uuid(), ownerId: z.string().min(1).max(100) });

/**
 * The starter workflow for agencies: demo, onboarding, build, client review, launch. A workspace owns its copy and
 * can change who does each step and how long it gets. Ongoing support after launch is the Client stage's check-ins.
 */
export const agencyFulfillment: { key: string; name: string; def: WorkflowDef } = {
  key: "fulfillment",
  name: "Website fulfillment",
  def: {
    phases: [
      { key: "demo", label: "Demo" },
      { key: "onboarding", label: "Onboarding", doneAction: "client.onboarded" },
      { key: "build", label: "Website build" },
      { key: "review", label: "Client review" },
      { key: "launch", label: "Launch" },
    ],
    steps: [
      { key: "build_demo", title: "Build the demo site", phase: "demo", trigger: "start", dependsOn: [], assign: { to: "user", userId: null }, dueDays: 3, requiresUrl: "demo", action: "demo.completed", forPackages: [], forAddOns: [] },
      { key: "demo_followup", title: "Send the demo and follow up", phase: "demo", trigger: "start", dependsOn: ["build_demo"], assign: { to: "owner", userId: null }, dueDays: 1 },
      { key: "kickoff", title: "Kickoff call and business details", phase: "onboarding", trigger: "signed", dependsOn: [], assign: { to: "owner", userId: null }, dueDays: 2 },
      { key: "brand_assets", title: "Collect logo, photos and brand colors", phase: "onboarding", trigger: "signed", dependsOn: [], assign: { to: "owner", userId: null }, dueDays: 3 },
      { key: "domain_access", title: "Get domain and hosting access", phase: "onboarding", trigger: "signed", dependsOn: [], assign: { to: "owner", userId: null }, dueDays: 3 },
      { key: "build_site", title: "Build the website", phase: "build", trigger: "signed", dependsOn: ["kickoff", "brand_assets", "domain_access"], assign: { to: "user", userId: null }, dueDays: 10 },
      { key: "client_review", title: "Client review and approval", phase: "review", trigger: "signed", dependsOn: ["build_site"], assign: { to: "owner", userId: null }, dueDays: 3 },
      { key: "launch_domain", title: "Connect the domain and hosting", phase: "launch", trigger: "signed", dependsOn: ["client_review"], assign: { to: "user", userId: null }, dueDays: 2 },
      { key: "launch_checks", title: "Launch checks: forms, speed, SEO, phones", phase: "launch", trigger: "signed", dependsOn: ["client_review"], assign: { to: "user", userId: null }, dueDays: 2 },
      { key: "store_setup", title: "Set up the online store and payments", phase: "build", trigger: "signed", dependsOn: ["kickoff", "brand_assets", "domain_access"], assign: { to: "user", userId: null }, dueDays: 7, forPackages: [], forAddOns: ["online_store"] },
      { key: "booking_setup", title: "Set up online booking", phase: "build", trigger: "signed", dependsOn: ["kickoff", "brand_assets", "domain_access"], assign: { to: "user", userId: null }, dueDays: 5, forPackages: [], forAddOns: ["booking"] },
      { key: "business_profile", title: "Set up their Google Business Profile", phase: "launch", trigger: "signed", dependsOn: ["client_review"], assign: { to: "owner", userId: null }, dueDays: 3, forPackages: ["growth", "elite"], forAddOns: [] },
      { key: "seo_setup", title: "Local SEO setup and search console", phase: "launch", trigger: "signed", dependsOn: ["client_review"], assign: { to: "user", userId: null }, dueDays: 3, forPackages: ["elite"], forAddOns: [] },
      { key: "go_live", title: "Launch the site", phase: "launch", trigger: "signed", dependsOn: ["launch_domain", "launch_checks"], assign: { to: "user", userId: null }, dueDays: 1, requiresUrl: "live", action: "site.launched" },
    ],
    // Labels match the business's Subscription tier. No prices: billing stays where it is.
    packages: [
      { key: "ultra_lite", label: "Ultra-Lite" },
      { key: "basic", label: "Basic" },
      { key: "growth", label: "Growth" },
      { key: "elite", label: "Elite" },
    ],
    addOns: [
      { key: "online_store", label: "Online store" },
      { key: "booking", label: "Online booking" },
    ],
  } as WorkflowDef,
};

// Fill in defaults (empty package and add-on limits) so the starter is used exactly as a saved workflow would be.
agencyFulfillment.def = workflowDef.parse(agencyFulfillment.def);

/**
 * Adds the starter's packages, add-ons and steps that a workspace's workflow is missing, keyed by key. Nothing the
 * workspace already has is changed. Steps whose phase or dependencies are missing are left out.
 */
export function mergeStarter(def: WorkflowDef, starter: WorkflowDef): WorkflowDef {
  const out: WorkflowDef = structuredClone(def);
  const has = (list: { key: string }[], k: string) => list.some((x) => x.key === k);
  for (const p of starter.packages) if (!has(out.packages, p.key)) out.packages.push(p);
  for (const a of starter.addOns) if (!has(out.addOns, a.key)) out.addOns.push(a);
  for (const st of starter.steps) {
    if (has(out.steps, st.key) || !has(out.phases, st.phase) || !st.dependsOn.every((d) => has(out.steps, d))) continue;
    out.steps.push(structuredClone(st));
  }
  return workflowDef.parse(out);
}

/** A blank workflow for a workspace starting from nothing, so any industry can use workflows. */
export const blankWorkflow: WorkflowDef = {
  phases: [{ key: "work", label: "Work" }],
  steps: [{ key: "first_step", title: "First step", phase: "work", trigger: "start", dependsOn: [], assign: { to: "owner", userId: null }, dueDays: 2, forPackages: [], forAddOns: [] }],
  packages: [],
  addOns: [],
};

/** Replace a whole workflow from the editor. */
export const saveWorkflowInput = z.object({ name: z.string().trim().min(1).max(80), definition: workflowDef });

/** Starter workflows by industry template key. Other industries start with none. */
export const starterWorkflows: Record<string, { key: string; name: string; def: WorkflowDef }[]> = {
  agency: [agencyFulfillment],
};
