import { describe, expect, it } from "vitest";
import { ACTIVITY_ACTIONS, ACTION_LABELS, checkOccurredOn, countsAsPersonal, dedupeKeys, logActivityInput, originOf } from "./activity";
import { onReplied, onStageChange } from "./cadence";
import { agencyTemplate } from "./templates";
import type { StageDef } from "./types";

function agencyStages(): StageDef[] {
  return agencyTemplate.stages.map((s, i) => ({ id: `stage-${s.key}`, key: s.key, label: s.label, position: i, color: s.color, group: s.group, cadenceBehavior: s.cadenceBehavior, checkinDays: s.checkinDays ?? null, resurfaceDays: s.resurfaceDays ?? null, clearsTasks: s.clearsTasks ?? false, isDefaultNew: s.isDefaultNew ?? false }));
}
const stepsFor = () => agencyTemplate.cadence.map((c, i) => ({ id: `step-${i}`, day: c.day, channel: c.channel, position: i }));

describe("countsAsPersonal", () => {
  const human = { action: "call", origin: "human", actorId: "u1" };
  it("counts a person's own work", () => expect(countsAsPersonal(human)).toBe(true));
  it("never counts automated work, even with an actor", () => expect(countsAsPersonal({ ...human, origin: "automated" })).toBe(false));
  it("never counts rows from before tracking", () => {
    expect(countsAsPersonal({ action: null, origin: null, actorId: "u1" })).toBe(false);
    expect(originOf({ origin: null })).toBe("untracked");
  });
  it("needs a known person and a known action", () => {
    expect(countsAsPersonal({ ...human, actorId: null })).toBe(false);
    expect(countsAsPersonal({ ...human, action: "made.up" })).toBe(false);
  });
  it("does not credit what the other side did", () => {
    expect(countsAsPersonal({ ...human, action: "reply.received" })).toBe(false);
    expect(countsAsPersonal({ ...human, action: "demo.requested", origin: "automated", actorId: null })).toBe(false);
    expect(countsAsPersonal({ ...human, action: "demo.requested" })).toBe(true);
  });
  it("labels every action", () => {
    for (const a of ACTIVITY_ACTIONS) expect(ACTION_LABELS[a]).toBeTruthy();
  });
});

describe("logActivityInput", () => {
  const C = "00000000-0000-7000-8000-000000000001";
  it("still accepts the old phone app shape (type and body only)", () => {
    expect(logActivityInput.parse({ contactId: C, type: "call", body: "Left voicemail" })).toMatchObject({ action: "call", type: "call" });
    expect(logActivityInput.parse({ contactId: C, type: "note", body: "x" })).toMatchObject({ action: "note", type: "note" });
  });
  it("maps new actions to a timeline type older apps understand", () => {
    expect(logActivityInput.parse({ action: "visit", body: "Stopped by" })).toMatchObject({ type: "note", contactId: undefined });
    expect(logActivityInput.parse({ action: "text", body: "x" }).type).toBe("text");
  });
  it("needs something to log", () => {
    expect(() => logActivityInput.parse({ contactId: C, body: "x" })).toThrow();
    expect(() => logActivityInput.parse({ action: "call", body: "  " })).toThrow();
    expect(() => logActivityInput.parse({ action: "task.completed", body: "x" })).toThrow();
  });
});

describe("checkOccurredOn", () => {
  it("allows today and up to 30 days back", () => {
    expect(checkOccurredOn(undefined, "2026-12-19")).toBeNull();
    expect(checkOccurredOn("2026-12-19", "2026-12-19")).toBeNull();
    expect(checkOccurredOn("2026-11-19", "2026-12-19")).toBeNull();
  });
  it("refuses the future and older days", () => {
    expect(checkOccurredOn("2026-12-20", "2026-12-19")).toMatch(/not happened/);
    expect(checkOccurredOn("2026-11-18", "2026-12-19")).toMatch(/30 days/);
  });
});

describe("dedupe keys", () => {
  it("are stable for the same thing and differ otherwise", () => {
    expect(dedupeKeys.taskCompleted("a")).toBe(dedupeKeys.taskCompleted("a"));
    expect(dedupeKeys.manualLog("u1", "x")).not.toBe(dedupeKeys.manualLog("u2", "x"));
  });
});

describe("engine activities are tagged", () => {
  it("stage moves and replies carry an action", () => {
    const stages = agencyStages();
    const steps = stepsFor();
    const contact = { id: "c", ownerId: "u", stageId: stages[0].id, cadenceActive: true, cadenceDone: [], cadenceStartedOn: "2026-12-01", checkinFrequencyDays: null };
    const moved = onStageChange({ contact, from: stages[0], to: stages[1], openTasks: [], steps, today: "2026-12-19" });
    expect(moved.activities.find((a) => a.type === "stage")?.action).toBe("stage.changed");
    const replied = onReplied({ contact, stages, openTasks: [], steps, today: "2026-12-19" });
    expect(replied.activities.find((a) => a.type === "reply")?.action).toBe("reply.received");
  });
});
