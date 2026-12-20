import { describe, expect, it } from "vitest";
import { journey, journeyPercent, type JourneyInput } from "./journey";

const phase = (key: string, ...statuses: ("waiting" | "ready" | "done" | "skipped")[]) => ({ key, label: key.toUpperCase(), steps: statuses.map((status) => ({ status })) });
const states = (i: JourneyInput) => journey(i).map((m) => `${m.key}:${m.state}`);

describe("journey", () => {
  it("shows a fresh lead with no workflow", () => {
    const m = journey({ stageGroup: "active", stageLabel: "Reached Out", run: null });
    expect(m.map((x) => x.state)).toEqual(["current", "todo"]);
    expect(m[0].detail).toBe("Reached Out");
  });

  it("marks the phase with open steps as current and counts its steps", () => {
    const run = { status: "active" as const, phases: [phase("demo", "done", "ready"), phase("build", "waiting")] };
    const m = journey({ stageGroup: "active", stageLabel: "Contacted", run });
    expect(m.map((x) => `${x.key}:${x.state}`)).toEqual(["lead:done", "phase:demo:current", "phase:build:todo", "client:todo"]);
    expect(m[1].detail).toBe("1 of 2");
  });

  it("leaves out phases skipped for this business", () => {
    const run = { status: "active" as const, phases: [phase("demo", "skipped", "skipped"), phase("onboarding", "ready")] };
    expect(states({ stageGroup: "won", stageLabel: "Client", run })).toEqual(["lead:done", "phase:onboarding:current", "client:todo"]);
  });

  it("treats a finished workflow as an active client", () => {
    const run = { status: "completed" as const, phases: [phase("demo", "done"), phase("launch", "done")] };
    const m = journey({ stageGroup: "won", stageLabel: "Client", run });
    expect(m.map((x) => x.state)).toEqual(["done", "done", "done", "current"]);
    expect(journeyPercent(m)).toBe(100);
  });

  it("shows a client with no workflow as active", () => {
    expect(states({ stageGroup: "won", stageLabel: "Client", run: null })).toEqual(["lead:done", "client:current"]);
  });

  it("gives a percent between 0 and 100", () => {
    const run = { status: "active" as const, phases: [phase("a", "done"), phase("b", "ready"), phase("c", "waiting")] };
    const p = journeyPercent(journey({ stageGroup: "won", stageLabel: "Client", run }));
    expect(p).toBeGreaterThan(0);
    expect(p).toBeLessThan(100);
  });
});
