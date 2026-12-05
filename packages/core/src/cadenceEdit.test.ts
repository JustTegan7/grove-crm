import { describe, expect, it } from "vitest";
import { onComplete } from "./cadence";
import { planCadence, saveCadenceInput } from "./cadenceEdit";
import type { CadenceStepDef, ContactState, StageDef } from "./types";

const saved: CadenceStepDef[] = [
  { id: "a", day: 1, channel: "call", position: 0 },
  { id: "b", day: 3, channel: "text", position: 1 },
  { id: "c", day: 5, channel: "email", position: 2 },
];

describe("planCadence", () => {
  it("keeps matching steps, adds new ones, removes the rest, in day order", () => {
    const plan = planCadence(saved, [{ day: 7, channel: "call" }, { day: 1, channel: "call" }, { day: 3, channel: "email" }]);
    expect(plan.keep).toEqual([{ id: "a", position: 0 }]);
    expect(plan.insert).toEqual([{ day: 3, channel: "email", position: 1 }, { day: 7, channel: "call", position: 2 }]);
    expect(plan.remove).toEqual(["b", "c"]);
  });

  it("rejects duplicates and an empty cadence", () => {
    expect(saveCadenceInput.safeParse({ steps: [] }).success).toBe(false);
    expect(saveCadenceInput.safeParse({ steps: [{ day: 2, channel: "call" }, { day: 2, channel: "call" }] }).success).toBe(false);
    expect(saveCadenceInput.safeParse({ steps: [{ day: "2", channel: "call" }, { day: 2, channel: "text" }] }).success).toBe(true);
  });
});

describe("leads part way through when the cadence changes", () => {
  const stage: StageDef = { id: "s2", key: "reached_out", label: "Reached Out", position: 1, color: "#000", group: "active", cadenceBehavior: "start", checkinDays: null, resurfaceDays: null, clearsTasks: false, isDefaultNew: false };
  const contact = { id: "x", stageId: "s2", ownerId: "u", cadenceActive: true, cadenceDone: ["a"], cadenceStartedOn: "2026-12-01", checkinFrequencyDays: null } as unknown as ContactState;

  it("moves on to a later day when the finished step was removed", () => {
    const steps: CadenceStepDef[] = [
      { id: "a", day: 1, channel: "call", position: 0 },
      { id: "n2", day: 2, channel: "text", position: 1 },
      { id: "n7", day: 7, channel: "email", position: 2 },
    ];
    const fx = onComplete({ task: { id: "t", kind: "followup", cadenceStepId: "b", dueDate: "2026-12-03", stepDay: 3 }, contact, stages: [stage], steps, today: "2026-12-03" });
    expect(fx.createTasks[0]?.cadenceStepId).toBe("n7");
  });

  it("does not go back to a step added earlier than the one just finished", () => {
    const steps: CadenceStepDef[] = [
      { id: "a", day: 1, channel: "call", position: 0 },
      { id: "n2", day: 2, channel: "text", position: 1 },
      { id: "b", day: 3, channel: "text", position: 2 },
      { id: "c", day: 5, channel: "email", position: 3 },
    ];
    const fx = onComplete({ task: { id: "t", kind: "followup", cadenceStepId: "b", dueDate: "2026-12-03" }, contact, stages: [stage], steps, today: "2026-12-03" });
    expect(fx.createTasks[0]?.cadenceStepId).toBe("c");
  });
});
