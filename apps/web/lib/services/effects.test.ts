import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("../db", () => ({ db: () => { throw new Error("no db in tests"); } }));

import { activityRow } from "./effects";
import type { Ctx } from "./ctx";

const ctx: Ctx = { userId: "u1", name: "T", email: "t@x.com", role: "salesperson", workspace: { id: "ws1", name: "W", timezone: "America/Los_Angeles", visibility: "team" as const, emailFooter: null }, today: "2026-12-19" };

describe("activityRow attribution", () => {
  it("credits the signed-in person for their own actions", () => {
    const r = activityRow(ctx, "c1", { type: "system", action: "lead.created", body: "Added" });
    expect(r).toMatchObject({ actorId: "u1", origin: "human", workspaceId: "ws1", contactId: "c1", onTimeline: true });
  });
  it("records Grove's own work with no actor, even when acting for an owner", () => {
    const r = activityRow({ ...ctx, automated: true }, "c1", { type: "email", action: "email", body: "Sent automatically" });
    expect(r).toMatchObject({ actorId: null, origin: "automated" });
  });
  it("lets an event say it was automated inside a person's action (engine-scheduled tasks)", () => {
    const r = activityRow(ctx, "c1", { type: "system", action: "task.created", origin: "automated", body: "Task created", onTimeline: false });
    expect(r).toMatchObject({ actorId: null, origin: "automated", onTimeline: false });
  });
  it("always writes to the caller's workspace and gives each row its own id", () => {
    const a = activityRow(ctx, null, { type: "note", body: "x" });
    const b = activityRow({ ...ctx, workspace: { ...ctx.workspace, id: "ws2" } }, null, { type: "note", body: "x" });
    expect(a.workspaceId).toBe("ws1");
    expect(b.workspaceId).toBe("ws2");
    expect(a.id).not.toBe(b.id);
    expect(a.action).toBeNull();
  });
});
