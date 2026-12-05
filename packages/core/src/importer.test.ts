import { describe, expect, it } from "vitest";
import { DECIDE_TITLE } from "./cadence";
import {
  guessField,
  guessMapping,
  guessStage,
  importStartEffects,
  isSensitiveHeader,
  normalizePhone,
  parseDay,
  parseTier,
  planImport,
  distinctStageValues,
  distinctValues,
  chunk,
  guessMember,
  parseCheckinDays,
  FOLLOW_UP_TITLE,
  IMPORT_FIELDS,
  MULTI_FIELDS,
  importTemplateCsv,
  type ImportOptions,
} from "./importer";
import { agencyTemplate, type IndustryTemplate } from "./templates";
import type { CadenceStepDef, ContactState, StageDef } from "./types";

const uuid = (n: number) => `00000000-0000-7000-8000-${String(n).padStart(12, "0")}`;

function build(t: IndustryTemplate) {
  const stages: StageDef[] = t.stages.map((s, i) => ({
    id: uuid(i + 1),
    key: s.key,
    label: s.label,
    position: i,
    color: s.color,
    group: s.group,
    cadenceBehavior: s.cadenceBehavior,
    checkinDays: s.checkinDays ?? null,
    resurfaceDays: s.resurfaceDays ?? null,
    clearsTasks: s.clearsTasks ?? false,
    isDefaultNew: s.isDefaultNew ?? false,
  }));
  const steps: CadenceStepDef[] = t.cadence.map((c, i) => ({ id: uuid(100 + i), day: c.day, channel: c.channel, position: i }));
  const byKey = (k: string) => stages.find((s) => s.key === k)!;
  return { stages, steps, byKey };
}

const { stages, steps, byKey } = build(agencyTemplate);
const TODAY = "2026-11-01";

// A made-up template with different names and days, to prove nothing is hardcoded.
const other = build({
  key: "made-up",
  name: "Made up",
  stages: [
    { key: "fresh", label: "Fresh", color: "#000", group: "active", cadenceBehavior: "start", isDefaultNew: true },
    { key: "talking", label: "Talking", color: "#000", group: "active", cadenceBehavior: "stop" },
    { key: "won", label: "Signed", color: "#000", group: "won", cadenceBehavior: "stop", checkinDays: 45 },
    { key: "later", label: "Later", color: "#000", group: "parked", cadenceBehavior: "stop", resurfaceDays: 30, clearsTasks: true },
  ],
  cadence: [
    { day: 2, channel: "call" },
    { day: 7, channel: "email" },
  ],
} as IndustryTemplate);

function contact(stageId: string): ContactState {
  return { id: "c1", ownerId: "u1", stageId, cadenceActive: false, cadenceDone: [], cadenceStartedOn: null, checkinFrequencyDays: null };
}

describe("headers", () => {
  it("guesses the obvious columns", () => {
    expect(guessMapping(["Business Name", "Niche", "Contact", "Phone", "Email", "Website", "Instagram", "Status", "Date Added", "Tier", "Live site URL", "Launch date", "Notes", "Random"])).toEqual([
      "name", "niche", "contactName", "phone", "email", "website", "social", "stage", "createdDate", "tier", "siteUrl", "launchDate", "notes", "skip",
    ]);
  });
  it("uses each field once", () => {
    expect(guessMapping(["Phone", "Cell"])).toEqual(["phone", "skip"]);
  });
  it("skips anything that looks like financing, credit, SSN or loan data", () => {
    for (const h of ["Credit score", "SSN", "Social Security #", "Loan amount", "Financing", "Bank account", "APR"]) {
      expect(isSensitiveHeader(h), h).toBe(true);
      expect(guessField(h), h).toBe("skip");
    }
    expect(isSensitiveHeader("Socials")).toBe(false);
    expect(guessField("Socials")).toBe("social");
  });
});

describe("values", () => {
  it("normalizes phones to digits", () => {
    expect(normalizePhone("(425) 555-0101")).toBe("4255550101");
    expect(normalizePhone("+1 425.555.0101")).toBe("4255550101");
  });
  it("parses common sheet dates to a day", () => {
    expect(parseDay("2026-10-05")).toBe("2026-10-05");
    expect(parseDay("10/5/2026")).toBe("2026-10-05");
    expect(parseDay("10/5/26")).toBe("2026-10-05");
    expect(parseDay("Oct 5, 2026")).toBe("2026-10-05");
    expect(parseDay("5 October 2026")).toBe("2026-10-05");
    expect(parseDay("10/5/2026 3:15 PM")).toBe("2026-10-05");
    expect(parseDay("2/30/2026")).toBeNull();
    expect(parseDay("soon")).toBeNull();
    expect(parseDay("")).toBeNull();
  });
  it("matches tiers loosely", () => {
    expect(parseTier("ultra lite")).toBe("Ultra-Lite");
    expect(parseTier("GROWTH")).toBe("Growth");
    expect(parseTier("Platinum")).toBeNull();
  });
  it("finds distinct stage values and auto-matches them", () => {
    const rows = [{ S: "Client" }, { S: "client" }, { S: "Recycle bin" }, { S: "" }, { S: "Hot" }];
    expect(distinctStageValues(rows, "S")).toEqual(["Client", "Recycle bin", "Hot"]);
    expect(guessStage("client", stages)).toBe(byKey("client").id);
    expect(guessStage("Recycle Bin", stages)).toBe(byKey("recycle").id);
    expect(guessStage("Hot", stages)).toBe("");
  });
  it("chunks", () => {
    expect(chunk([1, 2, 3, 4, 5], 2)).toEqual([[1, 2], [3, 4], [5]]);
  });
});

describe("planImport", () => {
  const headers = ["Business", "Phone", "Email", "Status", "Added", "Launch", "Tier", "Credit score"];
  const options: ImportOptions = {
    mapping: ["name", "phone", "email", "stage", "createdDate", "launchDate", "tier", "name"],
    defaultOwnerId: "u1",
    defaultStageId: byKey("new_lead").id,
    stageMap: { client: byKey("client").id, hot: "" },
    ownerMap: {},
  };
  const row = (b: string, p = "", extra: Partial<Record<string, string>> = {}) => ({ Business: b, Phone: p, Email: "", Status: "", Added: "", Launch: "", Tier: "", "Credit score": "720", ...extra });

  it("creates, dedupes against existing and the file, and reports errors", () => {
    const plan = planImport({
      headers,
      options,
      stages,
      today: TODAY,
      existing: [{ name: "Tata's Mexican", phone: "425-555-0000" }],
      rows: [
        row("Barclay's Salon", "(425) 555-0101"),
        row("  barclay's   salon ", ""), // same name as row above
        row("Other Shop", "+1 425 555 0101"), // same phone as row above
        row("TATA'S MEXICAN"), // existing name
        row("New Phone Shop", "4255550000"), // existing phone
        row("", "123"), // no name
        row("Bad Email Co", "", { Email: "nope" }),
        row("Bad Launch", "", { Launch: "someday" }),
        row("Client Co", "", { Status: "Client", Added: "9/1/2026", Launch: "2026-09-15", Tier: "growth" }),
        row("Hot Lead", "", { Status: "Hot" }),
        { Business: "", Phone: "", Email: "", Status: "", Added: "", Launch: "", Tier: "", "Credit score": "" },
      ],
    });
    expect(plan.create.map((r) => r.name)).toEqual(["Barclay's Salon", "Client Co", "Hot Lead"]);
    expect(plan.duplicates.map((d) => [d.line, d.reason])).toEqual([
      [3, "Same business name"],
      [4, "Same phone"],
      [5, "Same business name"],
      [6, "Same phone"],
    ]);
    expect(plan.errors.map((e) => e.line)).toEqual([7, 8, 9]);
    const client = plan.create[1];
    expect(client).toMatchObject({ stageId: byKey("client").id, createdOn: "2026-09-01", launchDate: "2026-09-15", tier: "Growth", line: 10 });
    expect(plan.create[2].stageId).toBe(byKey("new_lead").id);
    expect(plan.create[0].createdOn).toBe(TODAY);
  });

  it("never reads a sensitive column even if mapped", () => {
    const plan = planImport({
      headers: ["Credit score"],
      options: { ...options, mapping: ["name"] },
      stages,
      today: TODAY,
      existing: [],
      rows: [{ "Credit score": "720" }],
    });
    expect(plan.create).toHaveLength(0);
    expect(plan.errors[0].error).toMatch(/Business name/);
  });

  it("clamps future created dates to today", () => {
    const plan = planImport({ headers, options, stages, today: TODAY, existing: [], rows: [row("Future", "", { Added: "12/25/2026" })] });
    expect(plan.create[0].createdOn).toBe(TODAY);
  });
});

describe("importStartEffects", () => {
  it("starts the cadence from the created date, never due before today", () => {
    const fx = importStartEffects({ contact: contact(byKey("new_lead").id), stage: byKey("new_lead"), steps, createdOn: "2026-10-25", today: TODAY });
    expect(fx.contactPatch).toMatchObject({ cadenceActive: true, cadenceStartedOn: "2026-10-25" });
    expect(fx.createTasks).toHaveLength(1);
    expect(fx.createTasks[0]).toMatchObject({ kind: "followup", dueDate: TODAY, cadenceStepId: steps[0].id });
  });

  it("keeps future-relative due dates when created today", () => {
    const fx = importStartEffects({ contact: contact(other.byKey("fresh").id), stage: other.byKey("fresh"), steps: other.steps, createdOn: TODAY, today: TODAY });
    expect(fx.createTasks[0]).toMatchObject({ channel: "call", dueDate: "2026-11-02" });
  });

  it("gives a lead 14 or more days old one decide task instead of overdue follow-ups", () => {
    for (const t of [{ ...build(agencyTemplate), key: "new_lead" }, { ...other, key: "fresh" }]) {
      const fx = importStartEffects({ contact: contact(t.byKey(t.key).id), stage: t.byKey(t.key), steps: t.steps, createdOn: "2026-10-18", today: TODAY });
      expect(fx.createTasks).toHaveLength(1);
      expect(fx.createTasks[0]).toMatchObject({ kind: "decide", title: DECIDE_TITLE, dueDate: TODAY });
      expect(fx.contactPatch.cadenceActive).toBe(false);
    }
    const fresh = importStartEffects({ contact: contact(byKey("new_lead").id), stage: byKey("new_lead"), steps, createdOn: "2026-10-19", today: TODAY });
    expect(fresh.createTasks[0].kind).toBe("followup");
  });

  it("applies the same stale rule to any stage that starts a cadence", () => {
    const fx = importStartEffects({ contact: contact(byKey("reached_out").id), stage: byKey("reached_out"), steps, createdOn: "2026-08-01", today: TODAY });
    expect(fx.createTasks.map((t) => t.kind)).toEqual(["decide"]);
  });

  it("other stages use the engine's entry behavior from today", () => {
    const client = importStartEffects({ contact: contact(byKey("client").id), stage: byKey("client"), steps, createdOn: "2026-01-01", today: TODAY });
    expect(client.createTasks).toEqual([expect.objectContaining({ kind: "client", dueDate: "2026-12-01" })]);

    const recycle = importStartEffects({ contact: contact(byKey("recycle").id), stage: byKey("recycle"), steps, createdOn: "2026-01-01", today: TODAY });
    expect(recycle.createTasks).toEqual([expect.objectContaining({ kind: "resurface", dueDate: "2027-01-30" })]);

    const dnc = importStartEffects({ contact: contact(byKey("dnc").id), stage: byKey("dnc"), steps, createdOn: "2026-01-01", today: TODAY });
    expect(dnc.createTasks).toEqual([]);

    const contacted = importStartEffects({ contact: contact(byKey("contacted").id), stage: byKey("contacted"), steps, createdOn: "2026-01-01", today: TODAY });
    expect(contacted.createTasks).toEqual([]);

    const signed = importStartEffects({ contact: contact(other.byKey("won").id), stage: other.byKey("won"), steps: other.steps, createdOn: "2026-01-01", today: TODAY });
    expect(signed.createTasks).toEqual([expect.objectContaining({ kind: "client", dueDate: "2026-12-16" })]);
  });
});

describe("more import fields", () => {
  it("lists every field once with a group and a hint", () => {
    const keys = IMPORT_FIELDS.map((f) => f.key);
    expect(new Set(keys).size).toBe(keys.length);
    for (const f of IMPORT_FIELDS) expect(f.hint.length, f.key).toBeGreaterThan(0);
    expect([...MULTI_FIELDS].sort()).toEqual(["address", "contactName", "notes"]);
  });

  it("guesses the new columns without stealing the old ones", () => {
    expect(guessMapping(["Company", "Owner", "Assigned to", "Last contacted", "Next follow up", "Check-in frequency", "Notes", "Comments"])).toEqual([
      "name", "contactName", "owner", "lastContacted", "followUp", "checkinDays", "notes", "notes",
    ]);
    expect(guessField("Last contact")).toBe("lastContacted");
    expect(guessField("Follow up notes")).toBe("notes");
    expect(guessField("Sales rep")).toBe("owner");
    expect(guessField("Lead owner")).toBe("owner");
  });

  it("reads check-in frequencies", () => {
    expect(parseCheckinDays("Monthly")).toBe(30);
    expect(parseCheckinDays("every other month")).toBe(60);
    expect(parseCheckinDays("Bi-monthly")).toBe(60);
    expect(parseCheckinDays("quarterly")).toBe(90);
    expect(parseCheckinDays("every 2 weeks")).toBe(14);
    expect(parseCheckinDays("45")).toBe(45);
    expect(parseCheckinDays("6 weeks")).toBe(42);
    expect(parseCheckinDays("2 months")).toBe(60);
    expect(parseCheckinDays("3")).toBeNull();
    expect(parseCheckinDays("whenever")).toBeNull();
    expect(parseCheckinDays("")).toBeNull();
  });

  it("matches teammates by email, full name, then a unique first name", () => {
    const team = [
      { id: "t", name: "Tegan Rogers", email: "tegan@example.com" },
      { id: "c", name: "Canyon Smith", email: "canyon@example.com" },
      { id: "k1", name: "Karl A", email: null },
      { id: "k2", name: "Karl B", email: null },
    ];
    expect(guessMember("TEGAN@example.com", team)).toBe("t");
    expect(guessMember("canyon smith", team)).toBe("c");
    expect(guessMember("Canyon", team)).toBe("c");
    expect(guessMember("Karl", team)).toBe(""); // two Karls, so ask
    expect(guessMember("Nobody", team)).toBe("");
    expect(distinctValues([{ A: "Tegan" }, { A: "tegan" }, { A: "Canyon" }], "A")).toEqual(["Tegan", "Canyon"]);
  });

  it("fills owner, check-ins, last contacted, follow-up and combined notes", () => {
    const headers = ["Business", "Rep", "Check-ins", "Last contacted", "Next follow-up", "Notes", "Comments"];
    const plan = planImport({
      headers,
      options: {
        mapping: ["name", "owner", "checkinDays", "lastContacted", "followUp", "notes", "notes"],
        defaultOwnerId: "u1",
        defaultStageId: byKey("new_lead").id,
        stageMap: {},
        ownerMap: { canyon: "u2", ghost: "not-on-team" },
      },
      stages,
      today: TODAY,
      existing: [],
      memberIds: ["u1", "u2"],
      rows: [
        { Business: "A", Rep: "Canyon", "Check-ins": "monthly", "Last contacted": "10/20/2026", "Next follow-up": "11/10/2026", Notes: "Nice owner", Comments: "Wants a menu page" },
        { Business: "B", Rep: "Ghost", "Check-ins": "whenever", "Last contacted": "12/30/2026", "Next follow-up": "10/01/2026", Notes: "", Comments: "" },
        { Business: "C", Rep: "", "Check-ins": "", "Last contacted": "a while ago", "Next follow-up": "after the holidays", Notes: "", Comments: "Only comment" },
      ],
    });
    const [a, b, c] = plan.create;
    expect(a).toMatchObject({ ownerId: "u2", checkinDays: 30, lastContactedOn: "2026-10-20", followUpOn: "2026-11-10", notes: "Notes: Nice owner\nComments: Wants a menu page" });
    // Not on the team falls back to the default; future last contacted and past follow-up clamp to today.
    expect(b).toMatchObject({ ownerId: "u1", checkinDays: null, lastContactedOn: TODAY, followUpOn: TODAY, notes: "Check-ins from import: whenever" });
    // Unreadable dates are kept in notes, not lost.
    expect(c).toMatchObject({ lastContactedOn: null, followUpOn: null });
    expect(c.notes).toBe("Comments: Only comment\nLast contacted from import: a while ago\nFollow-up from import: after the holidays");
  });

  it("adds one follow-up reminder on the given day", () => {
    const fx = importStartEffects({ contact: contact(byKey("contacted").id), stage: byKey("contacted"), steps, createdOn: TODAY, today: TODAY, followUpOn: "2026-11-10" });
    expect(fx.createTasks.filter((t) => t.title === FOLLOW_UP_TITLE)).toEqual([
      { kind: "manual", channel: null, title: FOLLOW_UP_TITLE, dueDate: "2026-11-10", cadenceStepId: null, ownerId: "u1" },
    ]);
    const dnc = importStartEffects({ contact: contact(byKey("dnc").id), stage: byKey("dnc"), steps, createdOn: TODAY, today: TODAY, followUpOn: "2026-11-10" });
    expect(dnc.createTasks).toHaveLength(0);
  });
});

describe("template", () => {
  it("has every field, and its headers map straight back to those fields", () => {
    const [header, example] = importTemplateCsv().trim().split("\r\n");
    const labels = header.split(",");
    const keys = IMPORT_FIELDS.filter((f) => f.key !== "skip").map((f) => f.key);
    expect(labels).toHaveLength(keys.length);
    expect(guessMapping(labels)).toEqual(keys);
    expect(example.startsWith("Sample Coffee Co,")).toBe(true);
  });
});

describe("contact name and role columns", () => {
  it("guesses common contact and role headers", () => {
    for (const h of ["Contact Name", "Owner Name", "Decision Maker", "DM", "Contact Person", "Full Name", "Point of Contact"]) {
      expect(guessField(h), h).toBe("contactName");
    }
    for (const h of ["Role", "Title", "Job Title", "Contact Role", "Position", "Contact Title"]) {
      expect(guessField(h), h).toBe("contactRole");
    }
  });

  it("treats a second Name column as the contact and joins First and Last name", () => {
    expect(guessMapping(["Business", "Name", "Role"])).toEqual(["name", "contactName", "contactRole"]);
    expect(guessMapping(["Business Name", "First Name", "Last Name", "Title"])).toEqual(["name", "contactName", "contactName", "contactRole"]);
  });

  it("imports the joined contact name and the role", () => {
    const plan = planImport({
      headers: ["Business Name", "First Name", "Last Name", "Title"],
      rows: [{ "Business Name": "Moon Dragon Games", "First Name": "Sam", "Last Name": "Lee", Title: "Owner" }],
      options: { mapping: ["name", "contactName", "contactName", "contactRole"], defaultOwnerId: "u1", defaultStageId: stages[0].id, stageMap: {} } as ImportOptions,
      stages,
      existing: [],
      today: "2026-12-04",
    });
    expect(plan.create[0]).toMatchObject({ contactName: "Sam Lee", contactRole: "Owner" });
  });
});

describe("address columns", () => {
  it("guesses address parts and leaves Email Address alone", () => {
    expect(guessMapping(["Business", "Email Address", "Street", "City", "State", "Zip"])).toEqual(["name", "email", "address", "address", "address", "address"]);
    expect(guessField("Address")).toBe("address");
  });

  it("joins the parts with commas", () => {
    const plan = planImport({
      headers: ["Business", "Street", "City", "State", "Zip"],
      rows: [{ Business: "Next Level", Street: "1 Main St", City: "Everett", State: "WA", Zip: "" }],
      options: { mapping: ["name", "address", "address", "address", "address"], defaultOwnerId: "u1", defaultStageId: stages[0].id, stageMap: {} } as ImportOptions,
      stages,
      existing: [],
      today: "2026-12-04",
    });
    expect(plan.create[0].address).toBe("1 Main St, Everett, WA");
  });
});

describe("duplicates fill in blanks", () => {
  const stage = { id: "00000000-0000-7000-8000-000000000001", key: "new", label: "New Lead", position: 0, color: "#000", group: "active", cadenceBehavior: "start", checkinDays: null, resurfaceDays: null, clearsTasks: false, isDefaultNew: true } as const;
  const headers = ["Business", "Phone", "Email", "Address", "Notes"];
  const options = { mapping: ["name", "phone", "email", "address", "notes"] as ("name" | "phone" | "email" | "address" | "notes")[], defaultOwnerId: "u1", defaultStageId: stage.id, stageMap: {}, ownerMap: {} };
  const existing = [{ id: "c1", name: "Moon Dragon Games", phone: "425-555-0100", email: "owner@moon.com", address: null, notes: "Met at the shop" }];
  const run = (rows: Record<string, string>[], fill?: boolean) =>
    planImport({ headers, rows, options: { ...options, fillDuplicates: fill }, stages: [stage], existing, today: "2026-12-05" });

  it("fills only empty fields on the existing business and adds new notes", () => {
    const plan = run([{ Business: "moon dragon games", Phone: "", Email: "new@moon.com", Address: "123 Main St, Everett, WA", Notes: "Owner is Sam" }]);
    expect(plan.create).toHaveLength(0);
    expect(plan.updates).toEqual([{ id: "c1", name: "Moon Dragon Games", patch: { address: "123 Main St, Everett, WA" }, addNotes: ["Owner is Sam"], filled: ["Address", "Notes"] }]);
    expect(plan.duplicates[0]).toMatchObject({ reason: "Same business name", filled: ["Address", "Notes"] });
  });

  it("matches by phone, skips notes already there, and does nothing when switched off", () => {
    const byPhone = run([{ Business: "Moon Dragon", Phone: "(425) 555-0100", Email: "", Address: "9 Elm", Notes: "Met at the shop" }]);
    expect(byPhone.updates[0]).toMatchObject({ patch: { address: "9 Elm" }, addNotes: [], filled: ["Address"] });
    expect(run([{ Business: "Moon Dragon Games", Phone: "", Email: "", Address: "9 Elm", Notes: "" }], false).updates).toEqual([]);
  });

  it("a second duplicate does not refill what the first one filled", () => {
    const plan = run([
      { Business: "Moon Dragon Games", Phone: "", Email: "", Address: "First St", Notes: "" },
      { Business: "Moon Dragon Games", Phone: "", Email: "", Address: "Second St", Notes: "" },
    ]);
    expect(plan.updates[0]!.patch).toEqual({ address: "First St" });
    expect(plan.duplicates[1]!.filled).toEqual([]);
  });

  it("a repeat row in the same file fills the new row it repeats", () => {
    const plan = run([
      { Business: "Next Level", Phone: "", Email: "", Address: "", Notes: "" },
      { Business: "Next Level", Phone: "425-555-0199", Email: "nl@games.com", Address: "", Notes: "" },
    ]);
    expect(plan.create).toHaveLength(1);
    expect(plan.create[0]).toMatchObject({ phone: "425-555-0199", email: "nl@games.com" });
  });
});
