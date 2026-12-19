import { describe, expect, it } from "vitest";
import { addCommitmentInput, cleanMemberNotes, commitmentStatus, commitmentWeek, defaultCommitmentDue } from "./reviews";

const review = { from: "2026-12-14", to: "2026-12-20" };

describe("commitments", () => {
  it("are for the week after the review", () => {
    expect(commitmentWeek(review)).toEqual({ from: "2026-12-21", to: "2026-12-27" });
  });
  it("default to that Friday, or today if it has passed", () => {
    expect(defaultCommitmentDue(review, "2026-12-21")).toBe("2026-12-25");
    expect(defaultCommitmentDue({ from: "2026-11-30", to: "2026-12-06" }, "2026-12-19")).toBe("2026-12-19");
  });
  it("read their status from the task", () => {
    expect(commitmentStatus(null, "2026-12-19")).toBe("removed");
    expect(commitmentStatus({ doneAt: null, deletedAt: new Date(), dueDate: "2026-12-25" }, "2026-12-19")).toBe("removed");
    expect(commitmentStatus({ doneAt: new Date(), deletedAt: null, dueDate: "2026-12-01" }, "2026-12-19")).toBe("done");
    expect(commitmentStatus({ doneAt: null, deletedAt: null, dueDate: "2026-12-18" }, "2026-12-19")).toBe("overdue");
    expect(commitmentStatus({ doneAt: null, deletedAt: null, dueDate: "2026-12-19" }, "2026-12-19")).toBe("open");
  });
  it("need words", () => {
    expect(() => addCommitmentInput.parse({ reviewId: "00000000-0000-7000-8000-000000000001", userId: "u", text: "   ", dueDate: "2026-12-25" })).toThrow();
  });
});

describe("member notes", () => {
  it("drop blanks and people no longer on the team", () => {
    expect(cleanMemberNotes({ a: "  good week ", b: "  ", gone: "x" }, ["a", "b"])).toEqual({ a: "good week" });
  });
});
