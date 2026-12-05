import { describe, expect, it } from "vitest";
import { autoEmailEligible } from "./autoEmail";

const today = "2026-12-10";
const task = { kind: "followup", channel: "email", dueDate: today };
const contact = { email: "owner@shop.com", autoEmail: true, cadenceActive: true };

describe("autoEmailEligible", () => {
  it("sends email follow-ups due today or up to 2 days overdue", () => {
    expect(autoEmailEligible(task, contact, today)).toBe(true);
    expect(autoEmailEligible({ ...task, dueDate: "2026-12-08" }, contact, today)).toBe(true);
    expect(autoEmailEligible({ ...task, dueDate: "2026-12-07" }, contact, today)).toBe(false);
    expect(autoEmailEligible({ ...task, dueDate: "2026-12-11" }, contact, today)).toBe(false);
  });

  it("leaves calls, texts, done, already picked up and switched off businesses alone", () => {
    expect(autoEmailEligible({ ...task, channel: "call" }, contact, today)).toBe(false);
    expect(autoEmailEligible({ ...task, kind: "manual" }, contact, today)).toBe(false);
    expect(autoEmailEligible({ ...task, doneAt: new Date() }, contact, today)).toBe(false);
    expect(autoEmailEligible({ ...task, autoSentAt: new Date() }, contact, today)).toBe(false);
    expect(autoEmailEligible(task, { ...contact, autoEmail: false }, today)).toBe(false);
    expect(autoEmailEligible(task, { ...contact, cadenceActive: false }, today)).toBe(false);
    expect(autoEmailEligible(task, { ...contact, email: "  " }, today)).toBe(false);
  });
});
