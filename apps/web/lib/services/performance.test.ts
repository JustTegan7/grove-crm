import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("../db", () => ({ db: () => { throw new Error("no db in tests"); } }));
vi.mock("./workspace", () => ({
  loadMembers: async () => [
    { id: "rep", name: "Rep", email: "r@x.com", role: "salesperson", color: "#000" },
    { id: "boss", name: "Boss", email: "b@x.com", role: "owner", color: "#000" },
  ],
}));

import { getMemberActivity, setGoals } from "./performance";
import type { Ctx } from "./ctx";

const base: Ctx = { userId: "rep", name: "Rep", email: "r@x.com", role: "salesperson", workspace: { id: "ws1", name: "W", timezone: "America/Los_Angeles", visibility: "own" as const, emailFooter: null }, today: "2026-12-19" };

describe("performance permissions", () => {
  it("only owners and managers set goals", async () => {
    await expect(setGoals(base, { userId: "rep", goals: [] })).rejects.toThrow(/access/);
  });
  it("refuses goals for someone outside the team, before writing anything", async () => {
    await expect(setGoals({ ...base, role: "owner" }, { userId: "stranger", goals: [{ metric: "call", target: 5 }] })).rejects.toThrow(/not on this team/);
  });
  it("hides a teammate's activity from a salesperson in a private workspace", async () => {
    await expect(getMemberActivity(base, { userId: "boss" })).rejects.toThrow(/not found/);
  });
  it("lets a salesperson see teammates in a shared workspace (it reaches the query)", async () => {
    await expect(getMemberActivity({ ...base, workspace: { ...base.workspace, visibility: "team" } }, { userId: "boss" })).rejects.toThrow(/no db/);
  });
  it("rejects a bad range before querying", async () => {
    await expect(getMemberActivity(base, { from: "2026-01-01", to: "2026-12-01" })).rejects.toThrow(/92/);
  });
});
