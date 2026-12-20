import { describe, expect, it } from "vitest";
import { planToday, todayGroupFor } from "./today";

const T = "2026-12-19";

describe("todayGroupFor", () => {
  it("puts blocked work in its own group whatever the date", () => {
    expect(todayGroupFor({ dueDate: "2026-12-01", blockedReason: "Waiting on logo" }, T)).toBe("blocked");
    expect(todayGroupFor({ dueDate: T, blockedReason: "Waiting on logo", workflow: true }, T)).toBe("blocked");
  });
  it("puts overdue and due today first, build work or not", () => {
    expect(todayGroupFor({ dueDate: "2026-12-18", workflow: true }, T)).toBe("overdue");
    expect(todayGroupFor({ dueDate: T, commitment: true }, T)).toBe("today");
  });
  it("lifts later build work and commitments out of coming up", () => {
    expect(todayGroupFor({ dueDate: "2026-12-22", workflow: true }, T)).toBe("build");
    expect(todayGroupFor({ dueDate: "2026-12-22", commitment: true }, T)).toBe("commitments");
    expect(todayGroupFor({ dueDate: "2026-12-22" }, T)).toBe("later");
  });
  it("ignores a blank blocked reason", () => {
    expect(todayGroupFor({ dueDate: T, blockedReason: "" }, T)).toBe("today");
  });
});

describe("planToday", () => {
  it("places every task once and keeps order", () => {
    const tasks = [
      { id: "a", dueDate: "2026-12-17" },
      { id: "b", dueDate: "2026-12-18" },
      { id: "c", dueDate: T, blockedReason: "x" },
      { id: "d", dueDate: "2026-12-21", workflow: true },
      { id: "e", dueDate: "2026-12-23" },
    ];
    const p = planToday(tasks, T);
    expect(p.overdue.map((t) => t.id)).toEqual(["a", "b"]);
    expect(p.blocked.map((t) => t.id)).toEqual(["c"]);
    expect(p.build.map((t) => t.id)).toEqual(["d"]);
    expect(p.later.map((t) => t.id)).toEqual(["e"]);
    expect(Object.values(p).flat()).toHaveLength(tasks.length);
  });
});
