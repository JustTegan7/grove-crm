import { describe, expect, it } from "vitest";
import { buildReport, isFullWeek, previousRange, rangeDays, resolveRange, scaledTarget, setGoalsInput, weekOf, weekdayIndex, type PerfEvent } from "./performance";

describe("weeks", () => {
  it("run Monday to Sunday", () => {
    expect(weekdayIndex("2026-12-14")).toBe(0); // Monday
    expect(weekdayIndex("2026-12-20")).toBe(6); // Sunday
    expect(weekOf("2026-12-19")).toEqual({ from: "2026-12-14", to: "2026-12-20" });
  });
  it("put Sunday in the week that started on the Monday before, and Monday in a new week", () => {
    expect(weekOf("2026-12-20")).toEqual({ from: "2026-12-14", to: "2026-12-20" });
    expect(weekOf("2026-12-21")).toEqual({ from: "2026-12-21", to: "2026-12-27" });
  });
  it("cross months and years", () => {
    expect(weekOf("2027-01-01")).toEqual({ from: "2026-12-28", to: "2027-01-03" });
    expect(weekOf("2028-03-01")).toEqual({ from: "2028-02-28", to: "2028-03-05" }); // leap year
  });
  it("compare with the week before", () => {
    expect(previousRange({ from: "2026-12-14", to: "2026-12-20" })).toEqual({ from: "2026-12-07", to: "2026-12-13" });
    expect(previousRange({ from: "2026-12-01", to: "2026-12-10" })).toEqual({ from: "2026-11-21", to: "2026-11-30" });
  });
});

describe("resolveRange", () => {
  const today = "2026-12-19";
  it("defaults to this week, and one date means its week", () => {
    expect(resolveRange({}, today)).toEqual(weekOf(today));
    expect(resolveRange({ from: "2026-11-05" }, today)).toEqual(weekOf("2026-11-05"));
  });
  it("takes a custom range, either way round, up to 92 days", () => {
    expect(resolveRange({ from: "2026-12-10", to: "2026-12-01" }, today)).toEqual({ from: "2026-12-01", to: "2026-12-10" });
    expect(isFullWeek({ from: "2026-12-01", to: "2026-12-10" })).toBe(false);
    expect(() => resolveRange({ from: "2026-01-01", to: "2026-12-01" }, today)).toThrow(/92/);
  });
});

describe("goals", () => {
  it("scale with the range and never round to zero", () => {
    expect(scaledTarget(10, weekOf("2026-12-19"))).toBe(10);
    expect(scaledTarget(10, { from: "2026-12-01", to: "2026-12-14" })).toBe(20);
    expect(scaledTarget(1, { from: "2026-12-01", to: "2026-12-01" })).toBe(1);
    expect(scaledTarget(0, weekOf("2026-12-19"))).toBe(0);
    expect(rangeDays({ from: "2026-12-01", to: "2026-12-14" })).toBe(14);
  });
  it("reject unknown metrics and repeats", () => {
    expect(() => setGoalsInput.parse({ userId: "u", goals: [{ metric: "made.up", target: 1 }] })).toThrow();
    expect(() => setGoalsInput.parse({ userId: "u", goals: [{ metric: "call", target: 1 }, { metric: "call", target: 2 }] })).toThrow();
  });
});

describe("buildReport", () => {
  const range = weekOf("2026-12-19");
  const members = [{ id: "a", name: "Ann" }, { id: "b", name: "Ben" }, { id: "z", name: "Zoe" }];
  const ev = (actorId: string | null, action: string | null, origin: string | null, day: string): PerfEvent => ({ actorId, action, origin, day });
  const events = [
    ev("a", "call", "human", "2026-12-14"),
    ev("a", "call", "human", "2026-12-20"), // Sunday counts in this week
    ev("a", "call", "human", "2026-12-21"), // next Monday does not
    ev("a", "visit", "human", "2026-12-08"), // last week
    ev("b", "email", "human", "2026-12-15"),
    ev("a", "task.created", "human", "2026-12-15"), // bookkeeping, not an activity
    ev(null, "email", "automated", "2026-12-16"), // automatic email
    ev(null, "demo.requested", "automated", "2026-12-16"), // website request
    ev("a", "reply.received", "human", "2026-12-16"), // the lead's doing
    ev("a", null, null, "2026-12-16"), // before tracking
    ev("outsider", "call", "human", "2026-12-16"), // not a listed member
  ];
  const done = [
    { completedBy: "b", auto: false, day: "2026-12-15" }, // Ben did a task Ann owns: Ben gets it
    { completedBy: null, auto: true, day: "2026-12-16" },
    { completedBy: null, auto: false, day: "2026-12-16" },
    { completedBy: "b", auto: false, day: "2026-12-09" },
  ];
  const open = [
    { ownerId: "a", dueDate: "2026-12-18" },
    { ownerId: "a", dueDate: "2026-12-19" },
    { ownerId: "b", dueDate: "2026-12-30" },
  ];
  const goals = [{ userId: "a", metric: "call", target: 3 }, { userId: "a", metric: "nonsense", target: 5 }];
  const r = buildReport({ range, today: "2026-12-19", members, events, done, open, goals });
  const ann = r.members.find((m) => m.id === "a")!;
  const ben = r.members.find((m) => m.id === "b")!;
  const zoe = r.members.find((m) => m.id === "z")!;

  it("counts only a person's own work inside the week", () => {
    expect(ann.activities).toBe(2);
    expect(ann.byAction.call).toBe(2);
    expect(ann.byAction["task.created"]).toBe(1);
    expect(ann.previous.activities).toBe(1);
  });
  it("credits task completions to whoever pressed Done", () => {
    expect(ben.tasksCompleted).toBe(1);
    expect(ann.tasksCompleted).toBe(0);
    expect(ben.previous.tasksCompleted).toBe(1);
  });
  it("lists people with nothing recorded", () => {
    expect(zoe).toMatchObject({ activities: 0, tasksCompleted: 0, open: 0, overdue: 0 });
  });
  it("counts open and overdue as of today", () => {
    expect(ann).toMatchObject({ open: 2, overdue: 1 });
    expect(r.team).toMatchObject({ open: 3, overdue: 1 });
  });
  it("adds team totals from the listed people only", () => {
    expect(r.team.activities).toBe(3);
    expect(r.team.tasksCompleted).toBe(1);
    expect(r.team.previous).toMatchObject({ activities: 1, tasksCompleted: 1 });
  });
  it("splits people, automatic and before tracking", () => {
    // people: Ann 2 calls + reply row + Ben email + Ben task; automatic: email, demo request, auto task; untracked: old row, old task
    expect(r.team.origin).toEqual({ human: 5, automated: 3, untracked: 2 });
  });
  it("shows goal progress and ignores unknown goals", () => {
    expect(ann.goals).toEqual([{ metric: "call", label: "Calls", target: 3, actual: 2, met: false }]);
  });
  it("keeps a salesperson's view to themselves", () => {
    const own = buildReport({ range, today: "2026-12-19", members: [members[1]], events: events.filter((e) => e.actorId === "b"), done: done.filter((d) => d.completedBy === "b"), open, goals });
    expect(own.members.map((m) => m.id)).toEqual(["b"]);
    expect(own.team.open).toBe(1);
    expect(own.team.origin.automated).toBe(0);
  });
});
