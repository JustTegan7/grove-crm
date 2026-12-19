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

import { blankWorkflow, mergeStarter, reselect, selectionFor, stepApplies } from "./workflow";

describe("packages and add-ons", () => {
  it("match a business by tier name, ignoring case and spaces, and keep only known add-ons", () => {
    expect(selectionFor(def, { tier: "Growth", addOns: ["online_store", "made_up"] })).toEqual({ packageKey: "growth", addOns: ["online_store"] });
    expect(selectionFor(def, { tier: "ultra lite", addOns: [] }).packageKey).toBe("ultra_lite");
    expect(selectionFor(def, { tier: null, addOns: [] }).packageKey).toBeNull();
  });
  it("a package limit leaves the step in when no package is set, so no work silently disappears", () => {
    const seo = def.steps.find((s) => s.key === "seo_setup")!;
    expect(stepApplies(seo, { packageKey: null, addOns: [] })).toBe(true);
    expect(stepApplies(seo, { packageKey: "basic", addOns: [] })).toBe(false);
    expect(stepApplies(seo, { packageKey: "elite", addOns: [] })).toBe(true);
    const store = def.steps.find((s) => s.key === "store_setup")!;
    expect(stepApplies(store, { packageKey: null, addOns: [] })).toBe(false);
    expect(stepApplies(store, { packageKey: "basic", addOns: ["online_store"] })).toBe(true);
  });
  it("skip steps outside the package at the start", () => {
    const s = initialStatuses(def, "signed", { packageKey: "basic", addOns: [] });
    expect(Object.entries(s).filter(([, v]) => v === "skipped").map(([k]) => k).sort()).toEqual(["booking_setup", "build_demo", "business_profile", "demo_followup", "seo_setup", "store_setup"]);
  });
  it("re-plan when the package changes, never touching finished steps or the demo skip", () => {
    const start = initialStatuses(def, "signed", { packageKey: "basic", addOns: [] });
    const r = reselect(def, { ...start, kickoff: "done" }, "signed", { packageKey: "elite", addOns: ["booking"] });
    expect(r.restored.sort()).toEqual(["booking_setup", "business_profile", "seo_setup"]);
    expect(r.statuses.build_demo).toBe("skipped");
    expect(r.statuses.kickoff).toBe("done");
    const down = reselect(def, { ...r.statuses, seo_setup: "ready" }, "signed", { packageKey: "basic", addOns: [] });
    expect(down.dropped.sort()).toEqual(["booking_setup", "business_profile", "seo_setup"]);
  });
  it("reject steps that name unknown packages or add-ons", () => {
    const bad = structuredClone(def);
    bad.steps[0].forAddOns = ["nope"];
    expect(() => workflowDef.parse(bad)).toThrow(/unknown add-on/);
  });
  it("merging the starter adds what is missing and changes nothing that exists", () => {
    const mine = structuredClone(def);
    mine.steps = mine.steps.filter((s) => !["seo_setup", "store_setup"].includes(s.key));
    mine.packages = mine.packages.filter((p) => p.key !== "elite");
    mine.steps[0].title = "My own title";
    const merged = mergeStarter(mine, def);
    expect(merged.steps.map((s) => s.key)).toEqual(expect.arrayContaining(["seo_setup", "store_setup"]));
    expect(merged.packages.map((p) => p.key)).toContain("elite");
    expect(merged.steps[0].title).toBe("My own title");
    // A blank workflow lacks the starter's phases, so nothing that cannot fit is added.
    expect(mergeStarter(blankWorkflow, def).steps.map((s) => s.key)).toEqual(["first_step"]);
  });
});
