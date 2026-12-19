import { describe, expect, it } from "vitest";
import { agencyFulfillment, assigneeFor, initialStatuses, planAdvance, waitingOn, workflowDef, type StepStatus } from "./workflow";

const def = workflowDef.parse(agencyFulfillment.def);
const with_ = (s: Record<string, StepStatus>, patch: Record<string, StepStatus>) => ({ ...s, ...patch });

describe("the starter workflow", () => {
  it("is valid and names no person", () => {
    expect(def.steps.every((s) => s.assign.userId === null)).toBe(true);
  });
});

describe("workflowDef", () => {
  const base = { phases: [{ key: "p", label: "P" }], steps: [{ key: "a", title: "A", phase: "p", trigger: "start", assign: { to: "owner" } }] };
  it("refuses loops, unknown steps, unknown phases and repeats", () => {
    expect(() => workflowDef.parse({ ...base, steps: [{ ...base.steps[0], dependsOn: ["b"] }, { ...base.steps[0], key: "b", dependsOn: ["a"] }] })).toThrow(/loop/);
    expect(() => workflowDef.parse({ ...base, steps: [{ ...base.steps[0], dependsOn: ["zzz"] }] })).toThrow(/unknown step/);
    expect(() => workflowDef.parse({ ...base, steps: [{ ...base.steps[0], phase: "nope" }] })).toThrow(/unknown phase/);
    expect(() => workflowDef.parse({ ...base, steps: [base.steps[0], base.steps[0]] })).toThrow(/twice/);
  });
});

describe("planAdvance", () => {
  it("a demo request makes only the demo build ready", () => {
    const s = initialStatuses(def, "demo");
    expect(planAdvance(def, s, false).ready).toEqual(["build_demo"]);
  });
  it("finishing the demo makes the salesperson's follow-up ready", () => {
    const s = with_(initialStatuses(def, "demo"), { build_demo: "done" });
    expect(planAdvance(def, s, false).ready).toEqual(["demo_followup"]);
  });
  it("onboarding waits for the client to sign, then all checklist items open together", () => {
    const s = with_(initialStatuses(def, "demo"), { build_demo: "done", demo_followup: "done" });
    expect(planAdvance(def, s, false).ready).toEqual([]);
    expect(planAdvance(def, s, true).ready).toEqual(["kickoff", "brand_assets", "domain_access"]);
  });
  it("the build waits for every onboarding item, and onboarding finishing is reported once", () => {
    const before = with_(initialStatuses(def, "signed"), { kickoff: "done", brand_assets: "done", domain_access: "ready" });
    expect(planAdvance(def, before, true).ready).toEqual([]);
    const after = with_(before, { domain_access: "done" });
    const plan = planAdvance(def, after, true, before);
    expect(plan.ready).toEqual(["build_site"]);
    expect(plan.phasesDone).toEqual(["onboarding"]);
    expect(planAdvance(def, after, true, after).phasesDone).toEqual([]);
  });
  it("starting at signing skips the demo steps, which do not count as a finished phase", () => {
    const s = initialStatuses(def, "signed");
    expect(s.build_demo).toBe("skipped");
    const plan = planAdvance(def, s, true, initialStatuses(def, "demo"));
    expect(plan.ready).toEqual(["kickoff", "brand_assets", "domain_access"]);
    expect(plan.phasesDone).not.toContain("demo");
  });
  it("approval opens both launch tasks, and go-live waits for both", () => {
    const s = Object.fromEntries(def.steps.map((x) => [x.key, "done"])) as Record<string, StepStatus>;
    const atReview = with_(s, { launch_domain: "waiting", launch_checks: "waiting", go_live: "waiting" });
    expect(planAdvance(def, atReview, true).ready).toEqual(["launch_domain", "launch_checks"]);
    expect(planAdvance(def, with_(atReview, { launch_domain: "done", launch_checks: "ready" }), true).ready).toEqual([]);
  });
  it("is complete only when everything is done or skipped", () => {
    const all = Object.fromEntries(def.steps.map((x) => [x.key, "done"])) as Record<string, StepStatus>;
    expect(planAdvance(def, all, true).complete).toBe(true);
    expect(planAdvance(def, with_(all, { go_live: "ready" }), true).complete).toBe(false);
  });
  it("explains what a step waits on", () => {
    const s = initialStatuses(def, "demo");
    expect(waitingOn(def, "build_site", s, false)).toEqual(["the client signing", "Kickoff call and business details", "Collect logo, photos and brand colors", "Get domain and hosting access"]);
  });
});

describe("assigneeFor", () => {
  const step = def.steps.find((s) => s.key === "build_site")!;
  it("owner steps follow the business owner; person steps stay with the person", () => {
    expect(assigneeFor(def.steps.find((s) => s.key === "kickoff")!, "rep", "starter")).toEqual({ ownerId: "rep", followsOwner: true });
    expect(assigneeFor({ ...step, assign: { to: "user", userId: "dev" } }, "rep", "starter")).toEqual({ ownerId: "dev", followsOwner: false });
    expect(assigneeFor(step, "rep", "starter")).toEqual({ ownerId: "starter", followsOwner: false });
  });
});
