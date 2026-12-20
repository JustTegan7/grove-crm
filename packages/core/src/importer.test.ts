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
  countOutcomes,
  failedRowsCsv,
  type ExistingContact,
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
    const outcome = (l: number) => plan.rows.find((r) => r.line === l)!;
    expect(outcome(3)).toMatchObject({ outcome: "skipped", reason: expect.stringMatching(/row 2/) }); // repeat in file
    expect(outcome(4)).toMatchObject({ outcome: "skipped", needsReview: true }); // same phone, different name
    expect(outcome(5)).toMatchObject({ outcome: "skipped", reason: "Already in Grove" }); // existing without an id
    expect(outcome(6)).toMatchObject({ outcome: "skipped", needsReview: true });
    expect(outcome(12)).toMatchObject({ outcome: "skipped", reason: "Blank row" });
    expect(plan.rows).toHaveLength(11);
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

describe("merging with businesses already in Grove", () => {
  const stage = { id: "00000000-0000-7000-8000-000000000001", key: "new", label: "New Lead", position: 0, color: "#000", group: "active", cadenceBehavior: "start", checkinDays: null, resurfaceDays: null, clearsTasks: false, isDefaultNew: true } as const;
  const headers = ["Business", "Phone", "Email", "Address", "Notes"];
  const base: ImportOptions = { mapping: ["name", "phone", "email", "address", "notes"], defaultOwnerId: "u1", defaultStageId: stage.id, stageMap: {}, ownerMap: {} };
  const existing = [
    { id: "c1", name: "Moon Dragon Games", phone: "425-555-0100", email: "owner@moon.com", address: null, notes: "Met at the shop", updatedAt: "2026-12-01 10:00:00+00" },
    { id: "c2", name: "Tata's Mexican", phone: "425-555-0200", email: null, address: "1 Main St", notes: null },
  ];
  const R = (Business: string, more: Partial<Record<string, string>> = {}) => ({ Business, Phone: "", Email: "", Address: "", Notes: "", ...more });
  const run = (rows: Record<string, string>[], opts: Partial<ImportOptions> = {}, ex: ExistingContact[] = existing) =>
    planImport({ headers, rows, options: { ...base, ...opts }, stages: [stage], existing: ex, today: "2026-12-20" });
  const sumsUp = (plan: ReturnType<typeof run>, rows: number) => {
    const c = countOutcomes(plan.rows);
    expect(c.total).toBe(rows);
    expect(c.created + c.updated + c.unchanged + c.skipped + c.failed).toBe(rows);
    expect(new Set(plan.rows.map((r) => r.line)).size).toBe(rows);
  };

  it("imports entirely new leads", () => {
    const plan = run([R("A Shop"), R("B Shop", { Phone: "425-555-9999" })]);
    expect(plan.create).toHaveLength(2);
    expect(countOutcomes(plan.rows)).toMatchObject({ created: 2 });
    sumsUp(plan, 2);
  });

  it("fills missing info on an existing lead by default and never touches owner or stage", () => {
    const plan = run([R("moon dragon games", { Address: "123 Main St, Everett, WA", Notes: "Owner is Sam" })]);
    expect(plan.create).toHaveLength(0);
    expect(plan.updates[0]).toMatchObject({ id: "c1", patch: { address: "123 Main St, Everett, WA" }, notesChange: "appended", notes: "Met at the shop\n\nOwner is Sam", expectedUpdatedAt: "2026-12-01 10:00:00+00" });
    expect(Object.keys(plan.updates[0].patch)).not.toContain("ownerId");
    expect(plan.rows[0]).toMatchObject({ outcome: "updated", contactId: "c1" });
  });

  it("does not overwrite populated fields with empty imported values", () => {
    const plan = run([R("Moon Dragon Games", { Email: "", Phone: "" })], { strategy: "preferImported" });
    expect(plan.updates).toHaveLength(0);
    expect(plan.rows[0].outcome).toBe("unchanged");
  });

  it("shows conflicts side by side, keeps Grove's value by default, and honors a field pick", () => {
    const rows = [R("Moon Dragon Games", { Email: "new@moon.com" })];
    const review = run(rows);
    expect(review.reviews[0].conflicts).toEqual([{ field: "email", label: "Email", existing: "owner@moon.com", imported: "new@moon.com", use: "existing" }]);
    expect(review.rows[0].outcome).toBe("unchanged");
    const picked = run(rows, { decisions: { "2": { fields: { email: "imported" } } } });
    expect(picked.updates[0].patch).toEqual({ email: "new@moon.com" });
    expect(picked.updates[0].replaced).toEqual([{ label: "Email", from: "owner@moon.com", to: "new@moon.com" }]);
  });

  it("prefer imported replaces conflicts; a row choice overrides the import-wide strategy", () => {
    const rows = [R("Moon Dragon Games", { Email: "new@moon.com", Address: "9 Elm" })];
    expect(run(rows, { strategy: "preferImported" }).updates[0].patch).toEqual({ email: "new@moon.com", address: "9 Elm" });
    expect(run(rows, { strategy: "preferImported", decisions: { "2": { action: "fill" } } }).updates[0].patch).toEqual({ address: "9 Elm" });
    expect(run(rows, { decisions: { "2": { action: "keep" } } }).updates).toHaveLength(0);
    expect(run(rows, { decisions: { "2": { action: "skip" } } }).rows[0]).toMatchObject({ outcome: "skipped" });
  });

  it("skip existing strategy leaves matches alone and still creates new leads", () => {
    const plan = run([R("Moon Dragon Games", { Address: "9 Elm" }), R("Brand New")], { strategy: "skip" });
    expect(plan.updates).toHaveLength(0);
    expect(plan.create.map((r) => r.name)).toEqual(["Brand New"]);
    expect(plan.rows[0]).toMatchObject({ outcome: "skipped" });
  });

  it("the older fillDuplicates switch still means skip when false", () => {
    expect(run([R("Moon Dragon Games", { Address: "9 Elm" })], { fillDuplicates: false }).updates).toHaveLength(0);
  });

  it("matches names loosely: punctuation, & and LLC don't make a new business", () => {
    const plan = run([R("Tatas Mexican LLC", { Email: "t@tatas.com" })]);
    expect(plan.create).toHaveLength(0);
    expect(plan.updates[0]).toMatchObject({ id: "c2", patch: { email: "t@tatas.com" } });
  });

  it("sends ambiguous matches to review instead of guessing", () => {
    const plan = run([
      R("Moon Dragon Cafe", { Phone: "(425) 555-0100" }), // same phone, different name
      R("Tata's Mexican", { Phone: "425-555-0999" }), // same name, different phone
    ]);
    expect(plan.ambiguous.map((a) => [a.line, a.reason])).toEqual([
      [2, "Same phone, different name"],
      [3, "Same name, different phone"],
    ]);
    expect(plan.ambiguous[0].candidates[0]).toMatchObject({ id: "c1", name: "Moon Dragon Games" });
    expect(countOutcomes(plan.rows)).toMatchObject({ skipped: 2, needsReview: 2 });
    const decided = run(
      [R("Moon Dragon Cafe", { Phone: "(425) 555-0100", Address: "5 Pine" }), R("Tata's Mexican", { Phone: "425-555-0999" })],
      { decisions: { "2": { targetId: "c1" }, "3": { action: "create" } } },
    );
    expect(decided.ambiguous).toHaveLength(0);
    expect(decided.updates[0]).toMatchObject({ id: "c1", patch: { address: "5 Pine" } });
    expect(decided.create.map((r) => r.name)).toEqual(["Tata's Mexican"]);
  });

  it("a name matching two businesses in Grove needs review", () => {
    const twins = [...existing, { id: "c3", name: "Moon Dragon Games", phone: null }];
    expect(run([R("Moon Dragon Games")], {}, twins).ambiguous[0].reason).toBe("Matches more than one business in Grove");
  });

  describe("notes", () => {
    const multi = "Line one\nLine two\n\nAfter a blank line";
    it("keeps multiline notes on new leads, with Windows line endings cleaned up", () => {
      const plan = run([R("Fresh Co", { Notes: "Line one\r\nLine two\r\n\r\nAfter a blank line  " })]);
      expect(plan.create[0].notes).toBe(multi);
    });
    it("appends, keeps or replaces on existing leads", () => {
      const rows = [R("Moon Dragon Games", { Notes: multi })];
      expect(run(rows).updates[0].notes).toBe(`Met at the shop\n\n${multi}`);
      expect(run(rows, { notesMode: "keep" }).updates).toHaveLength(0);
      expect(run(rows, { notesMode: "replace" }).updates[0]).toMatchObject({ notes: multi, notesChange: "replaced", previousNotes: "Met at the shop" });
      expect(run(rows, { decisions: { "2": { notes: "keep" } } }).updates).toHaveLength(0);
    });
    it("fills empty notes whatever the mode, and empty imported notes never erase", () => {
      expect(run([R("Tata's Mexican", { Notes: "Hi" })], { notesMode: "keep" }).updates[0]).toMatchObject({ notes: "Hi", notesChange: "filled" });
      expect(run([R("Moon Dragon Games", { Notes: "" })], { notesMode: "replace" }).updates).toHaveLength(0);
    });
    it("does not add the same notes twice on a reimport, even after Grove saved them with \\r\\n", () => {
      const after = [{ ...existing[0], notes: `Met at the shop\r\n\r\n${multi.replace(/\n/g, "\r\n")}` }];
      expect(run([R("Moon Dragon Games", { Notes: multi })], {}, after).rows[0].outcome).toBe("unchanged");
    });
    it("a short note is not mistaken for part of a longer line", () => {
      const ex = [{ ...existing[0], notes: "Called back Tuesday" }];
      expect(run([R("Moon Dragon Games", { Notes: "Called" })], {}, ex).updates[0].notes).toBe("Called back Tuesday\n\nCalled");
    });
    it("notes columns are guessed as notes even when they mention another field", () => {
      expect(guessMapping(["Business", "Phone", "Phone notes", "Last Contact Notes", "Instagram notes"])).toEqual(["name", "phone", "notes", "notes", "notes"]);
    });
    it("very long notes are cut, not a failed row", () => {
      const plan = run([R("Long Notes Co", { Notes: "x".repeat(12000) })]);
      expect(plan.create[0].notes).toHaveLength(10000);
    });
  });

  it("combines duplicate rows in the same file into one business, keeping differing values in notes", () => {
    const plan = run([
      R("Next Level", { Phone: "425-555-0199" }),
      R("Next Level", { Phone: "425-555-0111", Email: "nl@games.com", Notes: "Ask for Jo" }),
    ]);
    expect(plan.create).toHaveLength(1);
    expect(plan.create[0]).toMatchObject({ phone: "425-555-0199", email: "nl@games.com", combined: [3] });
    expect(plan.create[0].notes).toContain("From row 3, Phone: 425-555-0111");
    expect(plan.create[0].notes).toContain("Ask for Jo");
    expect(plan.rows.map((r) => r.outcome)).toEqual(["created", "skipped"]);
  });

  it("two rows for one existing business make one update", () => {
    const plan = run([R("Moon Dragon Games", { Address: "First St" }), R("Moon Dragon Games", { Address: "Second St", Notes: "Second" })]);
    expect(plan.updates).toHaveLength(1);
    expect(plan.updates[0]).toMatchObject({ patch: { address: "First St" }, lines: [2, 3] });
    expect(plan.rows.map((r) => r.outcome)).toEqual(["updated", "skipped"]);
  });

  it("reimporting the same file after it landed changes nothing", () => {
    const first = run([R("Fresh Co", { Phone: "425-555-7777", Notes: "Multi\nline" }), R("Moon Dragon Games", { Address: "7 Oak" })]);
    const landed: ExistingContact[] = [
      { ...existing[0], address: "7 Oak" },
      existing[1],
      { id: "c9", name: first.create[0].name, phone: first.create[0].phone, notes: first.create[0].notes },
    ];
    const again = run([R("Fresh Co", { Phone: "425-555-7777", Notes: "Multi\nline" }), R("Moon Dragon Games", { Address: "7 Oak" })], {}, landed);
    expect(again.create).toHaveLength(0);
    expect(again.updates).toHaveLength(0);
    expect(countOutcomes(again.rows)).toMatchObject({ unchanged: 2, total: 2 });
  });

  it("invalid rows fail on their own and every row reconciles", () => {
    const plan = run([R("Good"), R("", { Phone: "1" }), R("Bad Email", { Email: "nope" }), R("Moon Dragon Games", { Address: "3 Fir" }), R("Moon Dragon Games"), R("")]);
    expect(countOutcomes(plan.rows)).toEqual({ created: 1, updated: 1, unchanged: 0, skipped: 2, failed: 2, total: 6, needsReview: 0 });
    expect(plan.rows.find((r) => r.line === 4)!.reason).toBe("Check the email");
    sumsUp(plan, 6);
  });

  it("blank imported cells are blank, not conflicts", () => {
    const plan = run([R("Moon Dragon Games", { Phone: "", Email: "" })]);
    expect(plan.reviews[0].conflicts).toEqual([]);
  });

  it("failed rows export with their original values and the error", () => {
    expect(failedRowsCsv(["Business", "Notes"], [{ values: ["Bad, Inc", "a\nb"], error: "Check the email" }])).toBe('Business,Notes,Grove error\r\n"Bad, Inc","a\nb",Check the email\r\n');
  });
});
