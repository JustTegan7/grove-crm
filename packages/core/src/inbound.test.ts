import { describe, expect, it } from "vitest";
import { claimTask, contactedStage, inboundLeadInput, inboundNote, inboundTask, isFreshTimestamp, cleanAttribution, inboundBusinessName, type StageDef } from "./index";

const stage = (id: string, position: number, group: StageDef["group"], cadenceBehavior: StageDef["cadenceBehavior"]): StageDef => ({
  id, key: id, label: id, position, color: "#000", group, cadenceBehavior, checkinDays: null, resurfaceDays: null, clearsTasks: false, isDefaultNew: false,
});

describe("inbound leads", () => {
  it("needs an email or a phone", () => {
    expect(inboundLeadInput.safeParse({ name: "Sam" }).success).toBe(false);
    expect(inboundLeadInput.safeParse({ phone: "425 555 0100" }).success).toBe(true);
    expect(inboundLeadInput.safeParse({ email: "not-an-email" }).success).toBe(false);
  });

  it("lowercases email and keeps only sent attribution, in order", () => {
    const lead = inboundLeadInput.parse({ email: "Sam@Shop.COM", attribution: { gclid: "abc", utm_source: "google", utm_term: "" } });
    expect(lead.email).toBe("sam@shop.com");
    expect(cleanAttribution(lead)).toEqual({ utm_source: "google", gclid: "abc" });
    expect(Object.keys(cleanAttribution(lead))).toEqual(["utm_source", "gclid"]);
  });

  it("names the business from the best field available", () => {
    expect(inboundBusinessName(inboundLeadInput.parse({ businessName: "Moon Dragon", name: "Sam", email: "a@b.co" }))).toBe("Moon Dragon");
    expect(inboundBusinessName(inboundLeadInput.parse({ name: "Sam", email: "a@b.co" }))).toBe("Sam");
    expect(inboundBusinessName(inboundLeadInput.parse({ email: "a@b.co" }))).toBe("a@b.co");
  });

  it("finds the contacted stage by fields, not name", () => {
    const stages = [
      stage("proposal", 3, "active", "stop"),
      stage("new", 0, "active", "start"),
      stage("talking", 2, "active", "stop"),
      stage("won", 1, "won", "stop"),
    ];
    expect(contactedStage(stages)?.id).toBe("talking");
    expect(contactedStage([stage("new", 0, "active", "start")])).toBeUndefined();
  });

  it("accepts timestamps within 5 minutes only", () => {
    const now = 1_800_000_000_000;
    expect(isFreshTimestamp("1800000000", now)).toBe(true);
    expect(isFreshTimestamp(String(1_800_000_000 - 301), now)).toBe(false);
    expect(isFreshTimestamp(String(1_800_000_000 + 301), now)).toBe(false);
    expect(isFreshTimestamp("abc", now)).toBe(false);
  });

  it("makes a task due today and a note with attribution", () => {
    const lead = inboundLeadInput.parse({ name: "Sam", phone: "4255550100", message: "Need a site", attribution: { utm_campaign: "jan" } });
    const t = inboundTask(lead, "u1", "2027-01-05", false);
    expect(t).toMatchObject({ kind: "manual", channel: "call", dueDate: "2027-01-05", ownerId: "u1", cadenceStepId: null });
    expect(inboundTask(inboundLeadInput.parse({ email: "a@b.co" }), "u1", "2027-01-05", true).channel).toBe("email");
    const note = inboundNote(lead, false);
    expect(note).toContain("Message: Need a site");
    expect(note).toContain("utm_campaign: jan");
    expect(note).not.toContain("—");
  });

  it("gives the claimer a call task, or email when there is no phone", () => {
    expect(claimTask({ name: "Moon Dragon", contactName: "Sam", phone: "4255550100" }, "u2", "2027-01-05")).toMatchObject({ channel: "call", title: "Demo request: call Sam", ownerId: "u2", dueDate: "2027-01-05" });
    expect(claimTask({ name: "Moon Dragon", contactName: null, phone: null }, "u2", "2027-01-05").title).toBe("Demo request: email Moon Dragon");
  });
});
