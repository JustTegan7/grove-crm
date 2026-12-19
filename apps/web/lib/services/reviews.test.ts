import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("../db", () => ({ db: () => { throw new Error("no db in tests"); } }));
vi.mock("./workspace", () => ({ loadMembers: async () => [] }));

import { addCommitment, completeReview, listReviews, startReview } from "./reviews";
import type { Ctx } from "./ctx";

const rep: Ctx = { userId: "rep", name: "Rep", email: "r@x.com", role: "salesperson", workspace: { id: "ws1", name: "W", timezone: "America/Los_Angeles", visibility: "team" as const, emailFooter: null }, today: "2026-12-19" };
const owner: Ctx = { ...rep, userId: "boss", role: "owner" };
const R = "00000000-0000-7000-8000-000000000001";

describe("meeting review permissions", () => {
  it("salespeople in a private workspace cannot read reviews", async () => {
    await expect(listReviews({ ...rep, workspace: { ...rep.workspace, visibility: "own" } })).rejects.toThrow(/owners and managers/);
  });
  it("salespeople can read in a shared workspace (it reaches the query)", async () => {
    await expect(listReviews(rep)).rejects.toThrow(/no db/);
  });
  it("only owners and managers start, commit or finish", async () => {
    await expect(startReview(rep, { day: "2026-12-14" })).rejects.toThrow(/access/);
    await expect(addCommitment(rep, { reviewId: R, userId: "rep", text: "x", dueDate: "2026-12-25" })).rejects.toThrow(/access/);
    await expect(completeReview(rep, { id: R })).rejects.toThrow(/access/);
  });
  it("refuses a week that has not started", async () => {
    await expect(startReview(owner, { day: "2026-12-28" })).rejects.toThrow(/not started/);
  });
});
