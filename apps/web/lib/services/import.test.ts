import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("../db", () => ({ db: () => { throw new Error("no db in tests"); } }));

import { countOutcomes, planImport } from "@grove/core";
import { parseCsv, updateNote } from "./import";

const csv = (text: string) => new File([text], "leads.csv", { type: "text/csv" });

describe("parseCsv", () => {
  it("keeps blank lines so row numbers match the spreadsheet, and keeps multiline cells as one row", async () => {
    const text = 'Business,Notes\r\nA Shop,"Line one\r\nLine two"\r\n\r\nB Shop,ok\r\nC Shop,\r\n\r\n\r\n';
    const p = await parseCsv(csv(text));
    expect(p.rows.map((r) => r.Business)).toEqual(["A Shop", "", "B Shop", "C Shop"]); // trailing blanks dropped
    const plan = planImport({
      headers: p.headers,
      rows: p.rows,
      options: { mapping: ["name", "notes"], defaultOwnerId: "u1", defaultStageId: "00000000-0000-7000-8000-000000000001" },
      stages: [{ id: "00000000-0000-7000-8000-000000000001", key: "n", label: "New", position: 0, color: "#000", group: "active", cadenceBehavior: "stop", checkinDays: null, resurfaceDays: null, clearsTasks: false, isDefaultNew: true }],
      existing: [],
      today: "2026-12-20",
    });
    expect(plan.rows.map((r) => [r.line, r.outcome])).toEqual([[2, "created"], [3, "skipped"], [4, "created"], [5, "created"]]);
    expect(plan.create[0].notes).toBe("Line one\nLine two");
    expect(countOutcomes(plan.rows).total).toBe(4);
  });

  it("ignores extra cells on a long row instead of crashing", async () => {
    const p = await parseCsv(csv("Business,Phone\nA,1,extra,cells\n"));
    expect(p.rows).toEqual([{ Business: "A", Phone: "1" }]);
  });
});

describe("updateNote", () => {
  it("records what changed, the old values, and the previous notes when they are replaced", () => {
    const body = updateNote({
      id: "c1", name: "A", line: 2, lines: [2], patch: {}, notes: "new", notesChange: "replaced", previousNotes: "old\nnotes",
      filled: ["Email", "Notes"], replaced: [{ label: "Phone", from: "111", to: "222" }], expectedUpdatedAt: null,
    });
    expect(body).toBe('Import filled in: Email\nImport changed Phone: "111" to "222"\nImport replaced the notes. Previous notes:\nold\nnotes');
  });
});
