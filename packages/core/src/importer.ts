// CSV import rules. Pure functions: the web app parses the file and loads
// existing contacts, then hands plain data in here. No stage names appear in
// logic; behavior comes from the stage fields.

import { z } from "zod";
import { decideTask, onCreate } from "./cadence";
import { diffDays, type Ymd } from "./dates";
import { contactFields } from "./schemas";
import { TIERS, type CadenceStepDef, type ContactState, type Effects, type NewTask, type StageDef, type Tier } from "./types";

export const IMPORT_FIELD_GROUPS = ["Business", "Contact person", "Pipeline", "Client", "Other"] as const;
export type ImportFieldGroup = (typeof IMPORT_FIELD_GROUPS)[number];

/**
 * Every Grove field a CSV column can fill, grouped the way the import screen shows them.
 * `multi` fields can take more than one column; all others take one column each.
 */
export const IMPORT_FIELDS = [
  { key: "name", label: "Business name", group: "Business", hint: "Required. One row per business." },
  { key: "niche", label: "Niche", group: "Business", hint: "Industry or type, like Barbershop or Game shop." },
  { key: "website", label: "Website", group: "Business", hint: "Their current site, Yelp or Google page." },
  { key: "social", label: "Social", group: "Business", hint: "Instagram, Facebook or TikTok links." },
  { key: "address", label: "Address", group: "Business", hint: "Puts them on the map. Pick it for Street, City, State and Zip columns and they are joined.", multi: true },
  { key: "source", label: "Source", group: "Business", hint: "How you found them." },
  { key: "notes", label: "Notes", group: "Business", hint: "Pick this for more than one column and they are combined.", multi: true },
  { key: "contactName", label: "Contact name", group: "Contact person", hint: "The owner or manager you talk to. Pick it for First and Last name columns and they are joined.", multi: true },
  { key: "contactRole", label: "Contact role", group: "Contact person", hint: "Owner, Manager and so on." },
  { key: "phone", label: "Phone", group: "Contact person", hint: "Also used to spot duplicates." },
  { key: "email", label: "Email", group: "Contact person", hint: "Must look like an email or the row is left out." },
  { key: "stage", label: "Stage", group: "Pipeline", hint: "Each value is matched to a Grove stage on the next step." },
  { key: "owner", label: "Assigned to", group: "Pipeline", hint: "Teammate name or email. Matched to your team on the next step." },
  { key: "createdDate", label: "Date added", group: "Pipeline", hint: "Follow-ups count from this day." },
  { key: "lastContacted", label: "Last contacted", group: "Pipeline", hint: "Shown as the last activity on the business." },
  { key: "followUp", label: "Next follow-up", group: "Pipeline", hint: "Adds a reminder on that day. Past dates land on today." },
  { key: "tier", label: "Tier", group: "Client", hint: `One of ${TIERS.join(", ")}.` },
  { key: "siteUrl", label: "Live site URL", group: "Client", hint: "The site you built for them." },
  { key: "launchDate", label: "Launch date", group: "Client", hint: "When their site went live." },
  { key: "checkinDays", label: "Check-in frequency", group: "Client", hint: "Monthly, every other month, or a number of days (7 to 365)." },
  { key: "skip", label: "Skip this column", group: "Other", hint: "Not imported." },
] as const satisfies readonly { key: string; label: string; group: ImportFieldGroup; hint: string; multi?: boolean }[];
export type ImportField = (typeof IMPORT_FIELDS)[number]["key"];
const FIELD_KEYS = IMPORT_FIELDS.map((f) => f.key) as [ImportField, ...ImportField[]];

/** Leads in a cadence stage this many days old or more land as one decide task. */
export const STALE_IMPORT_DAYS = 14;
export const IMPORT_MAX_BYTES = 2 * 1024 * 1024;
export const IMPORT_MAX_ROWS = 5000;
export const IMPORT_PREVIEW_ROWS = 20;

// ---------- Headers ----------

const SENSITIVE = /(financ|credit|\bssn\b|social\s*security|\bloan|\bapr\b|bank|routing|account\s*(no|num|#)|income|salary|down\s*payment|\bfico\b)/i;

/** Headers that look like financing, credit, SSN or loan data. Grove never stores these. */
export function isSensitiveHeader(header: string): boolean {
  return SENSITIVE.test(header);
}

/** Fields that can take more than one column. */
export const MULTI_FIELDS: ReadonlySet<ImportField> = new Set(IMPORT_FIELDS.filter((f) => "multi" in f && f.multi).map((f) => f.key));

// Order matters: the first match wins, so the specific patterns come before the broad ones.
const GUESSES: [RegExp, ImportField][] = [
  // A column about notes is notes, even when it names a phone, a contact or a social ("Last contact notes", "Phone notes").
  [/\bnotes?\b|\bcomments?\b/i, "notes"],
  [/^(business|company|biz|account)?\s*(name)$|^business$|^company$/i, "name"],
  [/assigned|sales\s*(rep|person)|^rep$|^(lead|account)\s*owner$|handled\s*by|^salesperson$/i, "owner"],
  [/last\s*(contact|contacted|touch|call|called|spoke|reach)|contacted\s*on|last\s*activity/i, "lastContacted"],
  [/(next\s*)?follow[\s-]*up(\s*(date|on|day))?$|next\s*(contact|touch|call)|call\s*back(\s*date)?$/i, "followUp"],
  [/check[\s-]*ins?\b|frequency/i, "checkinDays"],
  [/niche|industry|category|vertical|type of business/i, "niche"],
  [/(contact|owner|manager|person|point of contact|poc|decision\s*maker|^dm)\s*(name)?$|^(first|last|full|given|sur)\s*name$|^(first|last)$|^surname$|^who$/i, "contactName"],
  [/role|title|position|^job$/i, "contactRole"],
  [/phone|mobile|cell|tel/i, "phone"],
  [/e-?mail/i, "email"],
  [/^(live\s*)?site\s*url$|live\s*(site|url)/i, "siteUrl"],
  [/website|web site|^url$|^site$|yelp/i, "website"],
  [/social|instagram|facebook|tiktok|linkedin|^ig$/i, "social"],
  [/address|street|^city$|^town$|^state$|^st$|^zip(\s*code)?$|^postal(\s*code)?$|^location$/i, "address"],
  [/source|how (we|did we) (found|find)|found (them|via)|lead source|referr/i, "source"],
  [/note|comment|details/i, "notes"],
  [/tier|plan|package|subscription/i, "tier"],
  [/launch/i, "launchDate"],
  [/created|date added|added on|^added$|first contact|^date$/i, "createdDate"],
  [/stage|status|pipeline/i, "stage"],
];

/** Best guess for one header. Sensitive-looking headers are always Skip. */
export function guessField(header: string): ImportField {
  const h = header.trim();
  if (!h || isSensitiveHeader(h)) return "skip";
  for (const [re, field] of GUESSES) if (re.test(h)) return field;
  return "skip";
}

/** Guesses for every header. Each field is used at most once (first match wins), except multi fields like Notes. */
export function guessMapping(headers: string[]): ImportField[] {
  const used = new Set<ImportField>();
  return headers.map((h) => {
    let g = guessField(h);
    // A second "Name" column next to the business name is the contact person.
    if (g === "name" && used.has("name") && /^(\w+\s+)?name$/i.test(h.trim())) g = "contactName";
    if (g === "skip" || (used.has(g) && !MULTI_FIELDS.has(g))) return "skip";
    used.add(g);
    return g;
  });
}

// ---------- Values ----------

/** Digits only, US country code dropped, for duplicate checks. */
export function normalizePhone(v: string | null | undefined): string {
  const d = (v ?? "").replace(/\D/g, "");
  return d.length === 11 && d.startsWith("1") ? d.slice(1) : d;
}

export function normalizeName(v: string | null | undefined): string {
  return (v ?? "").trim().toLowerCase().replace(/\s+/g, " ");
}

const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];

function ymdOf(y: number, m: number, d: number): Ymd | null {
  if (y < 100) y += 2000;
  if (m < 1 || m > 12 || d < 1 || d > 31 || y < 1990 || y > 2100) return null;
  const dt = new Date(Date.UTC(y, m - 1, d));
  if (dt.getUTCMonth() !== m - 1) return null; // e.g. Feb 30
  return dt.toISOString().slice(0, 10);
}

/** Accepts 2026-10-05, 10/5/2026, 10/5/26, Oct 5 2026, 5 Oct 2026. Times are ignored. Returns null otherwise. */
export function parseDay(v: string | null | undefined): Ymd | null {
  const s = (v ?? "").trim();
  if (!s) return null;
  let m = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/);
  if (m) return ymdOf(+m[1], +m[2], +m[3]);
  m = s.match(/^(\d{1,2})[/.-](\d{1,2})[/.-](\d{2}|\d{4})\b/);
  if (m) return ymdOf(+m[3], +m[1], +m[2]);
  m = s.match(/^([a-z]{3})[a-z]*\.?\s+(\d{1,2})(?:st|nd|rd|th)?,?\s+(\d{4})/i);
  if (m && MONTHS.includes(m[1].toLowerCase())) return ymdOf(+m[3], MONTHS.indexOf(m[1].toLowerCase()) + 1, +m[2]);
  m = s.match(/^(\d{1,2})\s+([a-z]{3})[a-z]*\.?,?\s+(\d{4})/i);
  if (m && MONTHS.includes(m[2].toLowerCase())) return ymdOf(+m[3], MONTHS.indexOf(m[2].toLowerCase()) + 1, +m[1]);
  return null;
}

/** Matches "growth", "ULTRA LITE", "ultra-lite" to a tier. */
export function parseTier(v: string | null | undefined): Tier | null {
  const k = (v ?? "").toLowerCase().replace(/[^a-z]/g, "");
  return TIERS.find((t) => t.toLowerCase().replace(/[^a-z]/g, "") === k) ?? null;
}

/**
 * How often to check in with a client, in days. Accepts "monthly", "every other month",
 * "bi-monthly", "quarterly", "weekly", "every 2 weeks", "30", "45 days", "6 weeks", "2 months".
 * Returns null when it is not clear or falls outside 7 to 365 days.
 */
export function parseCheckinDays(v: string | null | undefined): number | null {
  const s = (v ?? "").trim().toLowerCase().replace(/\s+/g, " ");
  if (!s) return null;
  const words: [RegExp, number][] = [
    [/^(every other month|bi-?monthly)$/, 60],
    [/^(monthly|every month|once a month)$/, 30],
    [/^(quarterly|every quarter)$/, 90],
    [/^(bi-?weekly|every other week)$/, 14],
    [/^(weekly|every week|once a week)$/, 7],
  ];
  for (const [re, days] of words) if (re.test(s)) return days;
  const m = s.match(/^(?:every )?(\d{1,3}) ?(d|days?|w|wks?|weeks?|m|mos?|months?)?$/);
  if (!m) return null;
  const n = Number(m[1]);
  const unit = m[2] ?? "d";
  const days = unit.startsWith("w") ? n * 7 : unit.startsWith("m") ? n * 30 : n;
  return days >= 7 && days <= 365 ? days : null;
}

export interface ImportMember {
  id: string;
  name: string;
  email: string | null;
}

/** Auto-match an "Assigned to" value to a teammate by email, full name, then first name. "" means use the default owner. */
export function guessMember(value: string, members: ImportMember[]): string {
  const k = normalizeName(value);
  if (!k) return "";
  const byEmail = members.find((m) => (m.email ?? "").trim().toLowerCase() === k);
  if (byEmail) return byEmail.id;
  const byName = members.filter((m) => normalizeName(m.name) === k);
  if (byName.length === 1) return byName[0].id;
  const byFirst = members.filter((m) => normalizeName(m.name).split(" ")[0] === k);
  return byFirst.length === 1 ? byFirst[0].id : "";
}

/** Distinct non-empty values in one column (Stage, Assigned to), in first-seen order. */
export function distinctValues(rows: Record<string, string>[], header: string | null): string[] {
  if (!header) return [];
  const seen = new Map<string, string>();
  for (const r of rows) {
    const v = (r[header] ?? "").trim();
    if (v && !seen.has(v.toLowerCase())) seen.set(v.toLowerCase(), v);
  }
  return [...seen.values()];
}

/** Kept for existing callers. */
export const distinctStageValues = distinctValues;

/** Auto-match a CSV stage value to a workspace stage by label or key. "" means use default. */
export function guessStage(value: string, stages: StageDef[]): string {
  const k = value.toLowerCase().replace(/[^a-z0-9]/g, "");
  const hit = stages.find((s) => s.label.toLowerCase().replace(/[^a-z0-9]/g, "") === k || s.key.toLowerCase().replace(/[^a-z0-9]/g, "") === k);
  return hit?.id ?? "";
}

// ---------- Merge choices ----------

/** Fields an import may write on a business already in Grove. Owner, stage, cadence, tasks and history are never touched. */
export const FILLABLE_FIELDS = ["niche", "contactName", "contactRole", "phone", "email", "website", "social", "address", "source", "siteUrl", "tier", "launchDate", "checkinDays"] as const;
export type FillableField = (typeof FILLABLE_FIELDS)[number];
export const FILL_LABELS: Record<FillableField | "notes", string> = {
  niche: "Niche",
  contactName: "Contact name",
  contactRole: "Role",
  phone: "Phone",
  email: "Email",
  website: "Website",
  social: "Socials",
  address: "Address",
  source: "Source",
  siteUrl: "Live site",
  tier: "Plan",
  launchDate: "Launch date",
  checkinDays: "Check-in frequency",
  notes: "Notes",
};

/** Import-wide choice for rows that match a business already in Grove. "review" is the recommended default. */
export const MERGE_STRATEGIES = ["review", "fill", "preferImported", "skip"] as const;
export type MergeStrategy = (typeof MERGE_STRATEGIES)[number];
export const MERGE_STRATEGY_LABELS: Record<MergeStrategy, { label: string; hint: string }> = {
  review: { label: "Fill missing info and review conflicts", hint: "Empty fields are filled. Where both have a value, Grove keeps its own unless you pick the file's. Recommended." },
  fill: { label: "Fill missing info only", hint: "Only empty fields are filled. Nothing already in Grove changes." },
  preferImported: { label: "Prefer the file's info", hint: "Values in the file replace Grove's. Empty cells never erase anything." },
  skip: { label: "Skip businesses already in Grove", hint: "Only new businesses are added." },
};

/** What to do with notes on a business already in Grove. */
export const NOTES_MODES = ["append", "keep", "replace"] as const;
export type NotesMode = (typeof NOTES_MODES)[number];
export const NOTES_MODE_LABELS: Record<NotesMode, string> = {
  append: "Add the file's notes under Grove's",
  keep: "Keep Grove's notes",
  replace: "Replace Grove's notes with the file's",
};

/** Per-row choice. merge, fill, replace and keep apply to a matched business; skip and create work on any match. */
export const LEAD_ACTIONS = ["merge", "fill", "replace", "keep", "skip", "create"] as const;
export type LeadAction = (typeof LEAD_ACTIONS)[number];
export const LEAD_ACTION_LABELS: Record<LeadAction, string> = {
  merge: "Merge (fill blanks, pick per field)",
  fill: "Fill missing info only",
  replace: "Replace with the file's info",
  keep: "Keep Grove's info",
  skip: "Skip this row",
  create: "Add as a new business",
};
const STRATEGY_ACTION: Record<MergeStrategy, LeadAction> = { review: "merge", fill: "fill", preferImported: "replace", skip: "skip" };

export const rowDecisionInput = z.object({
  action: z.enum(LEAD_ACTIONS).optional(),
  /** For a possible match: a business id, or "row:<n>" for an earlier row in the same file. */
  targetId: z.string().max(80).optional(),
  /** Per field on a conflict: keep Grove's value or use the file's. */
  fields: z.partialRecord(z.enum(FILLABLE_FIELDS), z.enum(["existing", "imported"])).optional(),
  notes: z.enum(NOTES_MODES).optional(),
});
export type RowDecision = z.infer<typeof rowDecisionInput>;

// ---------- Input schema ----------

export const importOptionsInput = z.object({
  /** One entry per CSV header, same order as the file. */
  mapping: z.array(z.enum(FIELD_KEYS)).max(200),
  defaultOwnerId: z.string().min(1),
  defaultStageId: z.string().uuid(),
  /** CSV stage value (lowercased) to stage id, or "" for the default stage. */
  stageMap: z.record(z.string(), z.string()).default({}),
  /** "Assigned to" value (lowercased) to member id, or "" for the default owner. */
  ownerMap: z.record(z.string(), z.string()).default({}),
  /** Older switch. false means skip businesses already in Grove. Ignored when strategy is set. */
  fillDuplicates: z.boolean().optional(),
  strategy: z.enum(MERGE_STRATEGIES).optional(),
  notesMode: z.enum(NOTES_MODES).optional(),
  /** Row number (as text) to that row's choice. Overrides the import-wide strategy. */
  decisions: z
    .record(z.string(), rowDecisionInput)
    .default({})
    .refine((d) => Object.keys(d).length <= IMPORT_MAX_ROWS, "Too many row choices."),
});
export type ImportOptions = z.input<typeof importOptionsInput>;
/** Options after validation, with defaults filled in. */
export type ParsedImportOptions = z.output<typeof importOptionsInput>;

/** The import-wide strategy in effect, honoring the older fillDuplicates switch. */
export function effectiveStrategy(o: Pick<ImportOptions, "strategy" | "fillDuplicates">): MergeStrategy {
  return o.strategy ?? (o.fillDuplicates === false ? "skip" : "review");
}

// ---------- Planning ----------

export interface ImportRow {
  line: number;
  name: string;
  niche: string | null;
  contactName: string | null;
  contactRole: string | null;
  phone: string | null;
  email: string | null;
  website: string | null;
  social: string | null;
  address: string | null;
  source: string | null;
  notes: string | null;
  tier: Tier | null;
  siteUrl: string | null;
  launchDate: Ymd | null;
  checkinDays: number | null;
  createdOn: Ymd;
  /** Day they were last contacted, never after today. */
  lastContactedOn: Ymd | null;
  /** Day for a follow-up reminder, never before today. */
  followUpOn: Ymd | null;
  stageId: string;
  ownerId: string;
  /** Later rows in the same file that were the same business and were combined into this one. */
  combined?: number[];
}

/** A business already in Grove. Only name and phone are needed to spot matches; the rest drives merging. */
export type ExistingContact = {
  id?: string;
  name: string;
  phone: string | null;
  notes?: string | null;
  address?: string | null;
  /** updated_at as text, so a write can check nobody changed the business since it was read. */
  updatedAt?: string | null;
} & Partial<Record<FillableField, string | number | null>>;

export type RowOutcome = "created" | "updated" | "unchanged" | "skipped" | "failed";
export const ROW_OUTCOMES: readonly RowOutcome[] = ["created", "updated", "unchanged", "skipped", "failed"];
export const ROW_OUTCOME_LABELS: Record<RowOutcome, string> = {
  created: "New businesses",
  updated: "Existing updated",
  unchanged: "Existing unchanged",
  skipped: "Skipped",
  failed: "Failed",
};

/** Exactly one per input row (blank rows included), so the totals always add up. */
export interface RowResult {
  line: number;
  name: string;
  outcome: RowOutcome;
  reason: string;
  contactId?: string;
  /** Set on rows that still need a choice (possible matches). */
  needsReview?: boolean;
}

export interface FieldConflict {
  field: FillableField;
  label: string;
  existing: string;
  imported: string;
  use: "existing" | "imported" | "merged";
}

/** One business already in Grove that rows in the file match, shown side by side on the review step. */
export interface MatchReview {
  line: number;
  contactId: string;
  existingName: string;
  importedName: string;
  matchedBy: string;
  action: LeadAction;
  conflicts: FieldConflict[];
  fills: { field: FillableField; label: string; imported: string }[];
  notes: { mode: NotesMode; existing: string; imported: string; result: NotesChange };
  combined: number[];
}

/** A row that might be a business already in Grove (or an earlier row), where a wrong guess would merge two businesses. */
export interface AmbiguousMatch {
  line: number;
  name: string;
  phone: string | null;
  address: string | null;
  reason: string;
  candidates: { id: string; name: string; phone: string | null; address: string | null }[];
}

export type NotesChange = "appended" | "replaced" | "filled" | null;

export interface ImportUpdate {
  id: string;
  name: string;
  line: number;
  /** Every row that fed this update. */
  lines: number[];
  /** Only fields that change. */
  patch: Partial<Record<FillableField, string | number>>;
  /** The full new notes when they change. */
  notes?: string;
  notesChange: NotesChange;
  previousNotes: string | null;
  filled: string[];
  /** Fields where Grove's value was replaced, with the old value, for the activity log. */
  replaced: { label: string; from: string; to: string }[];
  expectedUpdatedAt: string | null;
}

export interface ImportPlan {
  create: ImportRow[];
  updates: ImportUpdate[];
  reviews: MatchReview[];
  ambiguous: AmbiguousMatch[];
  /** One result per input row, in file order. */
  rows: RowResult[];
  /** Rows that failed validation (also in rows). */
  errors: { line: number; error: string }[];
}

const isBlank = (v: unknown) => v == null || (typeof v === "string" && !v.trim());
const str = (v: unknown) => (v == null ? "" : String(v));

/** Business name for matching: case, punctuation, "&", a leading "The" and trailing LLC, Inc, Co and similar don't count. */
export function looseName(v: string | null | undefined): string {
  const base = normalizeName(v)
    .replace(/&/g, " and ")
    .replace(/['’`]/g, "")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
  const trimmed = base.replace(/^the /, "").replace(/ (llc|inc|co|corp|corporation|company|ltd|pllc)$/, "").trim();
  return (trimmed || base).replace(/ /g, "");
}

/** Line endings to \n, trailing spaces off each line, ends trimmed. Blank lines inside are kept. */
export function normalizeNotes(v: string | null | undefined): string {
  return (v ?? "").replace(/\r\n?/g, "\n").split("\n").map((l) => l.replace(/\s+$/, "")).join("\n").trim();
}

const noteLines = (v: string) => normalizeNotes(v).split("\n").map((l) => l.trim().toLowerCase().replace(/\s+/g, " ")).filter(Boolean);

/** True when every line of `add` already appears in `have`, in order and back to back. Spacing and case don't count. */
export function notesContain(have: string | null | undefined, add: string | null | undefined): boolean {
  const a = noteLines(add ?? "");
  if (!a.length) return true;
  const h = noteLines(have ?? "");
  outer: for (let i = 0; i + a.length <= h.length; i++) {
    for (let j = 0; j < a.length; j++) if (h[i + j] !== a[j]) continue outer;
    return true;
  }
  return false;
}

export const NOTES_MAX = 10000;

/** Combines notes per the mode. An empty import never erases notes. A blank space in Grove is filled whatever the mode. */
export function mergeNotes(existing: string | null | undefined, imported: string | null | undefined, mode: NotesMode): { notes: string | null; change: NotesChange } {
  const have = normalizeNotes(existing);
  const add = normalizeNotes(imported);
  if (!add) return { notes: existing ?? null, change: null };
  if (!have) return { notes: add.slice(0, NOTES_MAX), change: "filled" };
  if (mode === "keep") return { notes: existing ?? null, change: null };
  if (mode === "replace") return noteLines(have).join("\n") === noteLines(add).join("\n") ? { notes: existing ?? null, change: null } : { notes: add.slice(0, NOTES_MAX), change: "replaced" };
  if (notesContain(have, add)) return { notes: existing ?? null, change: null };
  return { notes: `${have}\n\n${add}`.slice(0, NOTES_MAX), change: "appended" };
}

const urlKey = (v: string) => v.trim().toLowerCase().replace(/^https?:\/\//, "").replace(/^www\./, "").replace(/\/+$/, "");
const textKey = (v: string) => v.trim().toLowerCase().replace(/\s+/g, " ");

/** Whether two values mean the same thing for a field: phone digits, email case, url scheme and www don't count. */
export function sameValue(field: FillableField, a: unknown, b: unknown): boolean {
  if (isBlank(a) || isBlank(b)) return isBlank(a) && isBlank(b);
  const x = str(a);
  const y = str(b);
  if (field === "phone") {
    const px = normalizePhone(x);
    const py = normalizePhone(y);
    return px && py ? px === py : textKey(x) === textKey(y);
  }
  if (field === "website" || field === "siteUrl") return urlKey(x) === urlKey(y);
  if (field === "checkinDays") return Number(x) === Number(y);
  if (field === "social") return noteLines(x).map(urlKey).join("\n") === noteLines(y).map(urlKey).join("\n");
  return textKey(x) === textKey(y);
}

/** Socials from both, one per line, without repeats. Null when the result would be too long. */
function unionLines(existing: string, imported: string, max: number): string | null {
  const out = normalizeNotes(existing).split("\n").filter((l) => l.trim());
  const keys = new Set(out.map((l) => urlKey(l)));
  for (const l of normalizeNotes(imported).split(/\n|,\s*(?=\S)/)) {
    const k = urlKey(l);
    if (k && !keys.has(k)) {
      keys.add(k);
      out.push(l.trim());
    }
  }
  const joined = out.join("\n");
  return joined.length <= max ? joined : null;
}

/**
 * Copies values from a repeat row into empty fields of the row it repeats. Never overwrites:
 * a different value is kept in the notes as "From row N, Phone: ..." so nothing is lost.
 * Notes are added unless already there. Returns the labels filled.
 */
export function fillBlanks(target: Record<string, unknown>, row: ImportRow): string[] {
  const filled: string[] = [];
  const kept: string[] = [];
  for (const f of FILLABLE_FIELDS) {
    const v = row[f];
    if (isBlank(v)) continue;
    if (isBlank(target[f])) {
      target[f] = v;
      filled.push(FILL_LABELS[f]);
    } else if (!sameValue(f, target[f], v)) kept.push(`From row ${row.line}, ${FILL_LABELS[f]}: ${str(v)}`);
  }
  const add = [normalizeNotes(row.notes), ...kept].filter(Boolean).join("\n");
  const merged = mergeNotes(target.notes as string | null, add, "append");
  if (merged.change) {
    target.notes = merged.notes;
    filled.push(FILL_LABELS.notes);
  }
  return filled;
}

const rowSchema = z.object({
  name: contactFields.name,
  niche: contactFields.niche,
  contactName: contactFields.contactName,
  contactRole: contactFields.contactRole,
  phone: contactFields.phone,
  email: contactFields.email,
  website: contactFields.website,
  social: contactFields.social,
  address: contactFields.address,
  source: contactFields.source,
  notes: contactFields.notes,
  siteUrl: contactFields.siteUrl,
});

type Group = { key: string; row: ImportRow; lines: number[]; existing: (ExistingContact & { id: string }) | null; matchedBy: string };

/**
 * Turns parsed CSV rows into a plan. Every row gets exactly one outcome: created, updated,
 * unchanged, skipped or failed. Rows are matched against businesses already in Grove and
 * earlier rows in the file. A clear match (same name, or same name and phone) follows the
 * strategy or the row's own choice. A possible match (same phone with a different name, same
 * name with a different phone, or more than one business) waits for a choice and is skipped
 * until it gets one. `line` is the spreadsheet row number (header is row 1).
 */
export function planImport(args: {
  headers: string[];
  rows: Record<string, string>[];
  options: ImportOptions;
  stages: StageDef[];
  existing: ExistingContact[];
  today: Ymd;
  /** Team member ids. When given, an ownerMap choice outside the team falls back to the default owner. */
  memberIds?: string[];
}): ImportPlan {
  const { headers, rows, stages, existing, today, memberIds } = args;
  const options = { stageMap: {}, ownerMap: {}, decisions: {}, ...args.options } as ImportOptions & { stageMap: Record<string, string>; ownerMap: Record<string, string>; decisions: Record<string, RowDecision> };
  const strategy = effectiveStrategy(options);
  const defaultNotesMode: NotesMode = options.notesMode ?? "append";
  const col = (f: ImportField) => {
    const i = options.mapping.indexOf(f);
    return i >= 0 && headers[i] !== undefined && !isSensitiveHeader(headers[i]) ? headers[i] : null;
  };
  const cols = Object.fromEntries(FIELD_KEYS.map((f) => [f, col(f)])) as Record<ImportField, string | null>;
  const get = (r: Record<string, string>, f: ImportField) => {
    const h = cols[f];
    return h ? (r[h] ?? "").trim() : "";
  };
  const validStage = new Set(stages.map((s) => s.id));
  const validOwner = (id: string) => (memberIds ? memberIds.includes(id) : true);
  const headersFor = (f: ImportField) => headers.filter((h, i) => options.mapping[i] === f && h !== undefined && !isSensitiveHeader(h));
  // Every column mapped to Contact name (like First name and Last name), joined with a space in file order.
  const contactNameHeaders = headersFor("contactName");
  const contactNameOf = (r: Record<string, string>) => contactNameHeaders.map((h) => (r[h] ?? "").trim()).filter(Boolean).join(" ");
  // Every column mapped to Address (Street, City, State, Zip), joined with commas in file order.
  const addressHeaders = headersFor("address");
  const addressOf = (r: Record<string, string>) => addressHeaders.map((h) => (r[h] ?? "").trim()).filter(Boolean).join(", ");
  // Every column mapped to Notes. With more than one, each value is labeled with its column name. Line breaks are kept.
  const noteHeaders = headersFor("notes");
  const notesOf = (r: Record<string, string>) => {
    const parts = noteHeaders.map((h) => [h, normalizeNotes(r[h])] as const).filter(([, v]) => v);
    if (noteHeaders.length <= 1) return parts[0]?.[1] ?? "";
    return parts.map(([h, v]) => (v.includes("\n") ? `${h}:\n${v}` : `${h}: ${v}`)).join("\n");
  };

  const plan: ImportPlan = { create: [], updates: [], reviews: [], ambiguous: [], rows: [], errors: [] };
  const result = (line: number, name: string, outcome: RowOutcome, reason: string, extra: Partial<RowResult> = {}) =>
    plan.rows.push({ line, name, outcome, reason, ...extra });

  // Businesses already in Grove, by loose name and by phone.
  const byId = new Map<string, ExistingContact & { id: string }>();
  const existingByName = new Map<string, ExistingContact[]>();
  const existingByPhone = new Map<string, ExistingContact[]>();
  const push = (m: Map<string, ExistingContact[]>, k: string, e: ExistingContact) => m.set(k, [...(m.get(k) ?? []), e]);
  for (const e of existing) {
    if (e.id) byId.set(e.id, e as ExistingContact & { id: string });
    const n = looseName(e.name);
    if (n) push(existingByName, n, e);
    const ph = normalizePhone(e.phone);
    if (ph.length >= 7) push(existingByPhone, ph, e);
  }

  // Groups: one per business this file touches, new or already in Grove.
  const groups: Group[] = [];
  const groupByName = new Map<string, Group>();
  const groupByPhone = new Map<string, Group>();
  const groupByLine = new Map<number, Group>();
  const groupByContact = new Map<string, Group>();
  const index = (g: Group, name: string, phone: string | null) => {
    const n = looseName(name);
    if (n && !groupByName.has(n)) groupByName.set(n, g);
    const ph = normalizePhone(phone);
    if (ph.length >= 7 && !groupByPhone.has(ph)) groupByPhone.set(ph, g);
  };
  const newGroup = (row: ImportRow, e: Group["existing"], matchedBy: string) => {
    const g: Group = { key: e ? `c:${e.id}` : `r:${row.line}`, row, lines: [row.line], existing: e, matchedBy };
    groups.push(g);
    groupByLine.set(row.line, g);
    if (e) groupByContact.set(e.id, g);
    index(g, row.name, row.phone);
    if (e) index(g, e.name, e.phone as string | null);
    return g;
  };
  const fold = (g: Group, row: ImportRow) => {
    fillBlanks(g.row as unknown as Record<string, unknown>, row);
    g.lines.push(row.line);
    index(g, row.name, row.phone);
  };
  const toExisting = (row: ImportRow, e: ExistingContact, matchedBy: string) => {
    if (!e.id) return result(row.line, row.name, "skipped", "Already in Grove");
    const already = groupByContact.get(e.id);
    if (already) return fold(already, row);
    newGroup(row, e as ExistingContact & { id: string }, matchedBy);
  };

  rows.forEach((r, i) => {
    const line = i + 2;
    if (Object.values(r).every((v) => !(v ?? "").trim())) return result(line, "", "skipped", "Blank row");

    const parsed = rowSchema.safeParse({
      name: get(r, "name"),
      niche: get(r, "niche"),
      contactName: contactNameOf(r),
      contactRole: get(r, "contactRole"),
      phone: get(r, "phone"),
      email: get(r, "email"),
      website: get(r, "website"),
      social: get(r, "social"),
      address: addressOf(r),
      source: get(r, "source"),
      notes: notesOf(r).slice(0, NOTES_MAX),
      siteUrl: get(r, "siteUrl"),
    });
    if (!parsed.success) {
      const issue = parsed.error.issues[0];
      const field = issue?.path[0] ? FILL_LABELS[issue.path[0] as FillableField] ?? (issue.path[0] === "name" ? "Business name" : String(issue.path[0])) : "";
      const msg = issue?.code === "too_big" ? `${field} is too long` : issue?.message ?? "Check this row.";
      plan.errors.push({ line, error: msg });
      return result(line, get(r, "name"), "failed", msg);
    }
    const v = parsed.data;

    const launchRaw = get(r, "launchDate");
    const launchDate = parseDay(launchRaw);
    if (launchRaw && !launchDate) {
      const msg = `Launch date "${launchRaw}" is not a date`;
      plan.errors.push({ line, error: msg });
      return result(line, v.name, "failed", msg);
    }
    // Values Grove cannot read are kept in the notes instead of being lost.
    const extraNotes: string[] = [];
    const tierRaw = get(r, "tier");
    const tier = parseTier(tierRaw);
    if (tierRaw && !tier) extraNotes.push(`Tier from import: ${tierRaw}`);

    const checkinRaw = get(r, "checkinDays");
    const checkinDays = parseCheckinDays(checkinRaw);
    if (checkinRaw && checkinDays === null) extraNotes.push(`Check-ins from import: ${checkinRaw}`);

    const lastRaw = get(r, "lastContacted");
    const last = parseDay(lastRaw);
    if (lastRaw && !last) extraNotes.push(`Last contacted from import: ${lastRaw}`);
    const lastContactedOn = last ? (last > today ? today : last) : null;

    const followRaw = get(r, "followUp");
    const follow = parseDay(followRaw);
    if (followRaw && !follow) extraNotes.push(`Follow-up from import: ${followRaw}`);
    const followUpOn = follow ? (follow < today ? today : follow) : null;

    const ownerRaw = get(r, "owner");
    const ownerMapped = ownerRaw ? options.ownerMap[ownerRaw.toLowerCase()] : "";
    const ownerId = ownerMapped && validOwner(ownerMapped) ? ownerMapped : options.defaultOwnerId;

    const created = parseDay(get(r, "createdDate"));
    const createdOn = created && created <= today ? created : today;

    const stageRaw = get(r, "stage");
    const mapped = stageRaw ? options.stageMap[stageRaw.toLowerCase()] : "";
    const stageId = mapped && validStage.has(mapped) ? mapped : options.defaultStageId;

    const row: ImportRow = {
      line,
      name: v.name,
      niche: v.niche,
      contactName: v.contactName,
      contactRole: v.contactRole,
      phone: v.phone,
      email: v.email,
      website: v.website,
      social: v.social,
      address: v.address,
      source: v.source,
      notes: extraNotes.length ? [v.notes, ...extraNotes].filter(Boolean).join("\n").slice(0, NOTES_MAX) : v.notes,
      tier,
      siteUrl: v.siteUrl,
      launchDate,
      checkinDays,
      createdOn,
      lastContactedOn,
      followUpOn,
      stageId,
      ownerId,
    };

    const nameKey = looseName(v.name);
    const phoneKey = normalizePhone(v.phone);
    const decision = options.decisions[String(line)];

    if (decision?.action === "skip") return result(line, v.name, "skipped", "You chose to skip this row");

    // 1. The same business earlier in this file: combine into it.
    const sameNameInFile = groupByName.get(nameKey);
    if (sameNameInFile && decision?.action !== "create") return fold(sameNameInFile, row);
    const samePhoneInFile = phoneKey.length >= 7 ? groupByPhone.get(phoneKey) : undefined;

    // 2. Businesses already in Grove.
    const nameHits = existingByName.get(nameKey) ?? [];
    const phoneHits = phoneKey.length >= 7 ? existingByPhone.get(phoneKey) ?? [] : [];
    const cands = [...new Set([...nameHits, ...phoneHits])];

    let confident: { e: ExistingContact; by: string } | null = null;
    let reason = "";
    if (samePhoneInFile) reason = `Same phone as row ${samePhoneInFile.lines[0]}, different name`;
    else if (cands.length > 1) reason = "Matches more than one business in Grove";
    else if (cands.length === 1) {
      const e = cands[0];
      const named = nameHits.includes(e);
      const phoned = phoneHits.includes(e);
      const theirPhone = normalizePhone(e.phone);
      if (named && phoned) confident = { e, by: "Same name and phone" };
      else if (named && phoneKey.length >= 7 && theirPhone.length >= 7) reason = "Same name, different phone";
      else if (named) confident = { e, by: "Same business name" };
      else reason = "Same phone, different name";
    }

    if (!reason && !confident) {
      newGroup(row, null, "");
      return;
    }
    if (decision?.action === "create") {
      newGroup(row, null, "");
      return;
    }
    if (confident) {
      if (strategy === "skip" && !decision?.action) return result(line, v.name, "skipped", "Already in Grove (skipping existing businesses)");
      return toExisting(row, confident.e, confident.by);
    }

    // A possible match: use the row's choice, or wait for one.
    const target = decision?.targetId;
    if (target?.startsWith("row:")) {
      const g = groupByLine.get(Number(target.slice(4)));
      if (g) return fold(g, row);
    } else if (target && byId.has(target)) {
      return toExisting(row, byId.get(target)!, "Chosen by you");
    }
    const candidates = [
      ...(samePhoneInFile ? [{ id: `row:${samePhoneInFile.lines[0]}`, name: `${samePhoneInFile.row.name} (row ${samePhoneInFile.lines[0]} in this file)`, phone: samePhoneInFile.row.phone, address: samePhoneInFile.row.address }] : []),
      ...cands.filter((e) => e.id).map((e) => ({ id: e.id!, name: e.name, phone: (e.phone as string | null) ?? null, address: (e.address as string | null) ?? null })),
    ];
    plan.ambiguous.push({ line, name: v.name, phone: v.phone, address: v.address, reason, candidates });
    result(line, v.name, "skipped", `Needs review: ${reason}`, { needsReview: true });
  });

  // 3. What each group does.
  for (const g of groups) {
    const primary = g.lines[0];
    const repeat = `Same business as row ${primary}; combined into it`;
    for (const l of g.lines.slice(1)) result(l, g.row.name, "skipped", repeat);

    if (!g.existing) {
      if (g.lines.length > 1) g.row.combined = g.lines.slice(1);
      plan.create.push(g.row);
      result(primary, g.row.name, "created", "New business");
      continue;
    }

    const e = g.existing;
    const decision = options.decisions[String(primary)];
    const chosen = decision?.action;
    const action: LeadAction = chosen && chosen !== "skip" && chosen !== "create" ? chosen : STRATEGY_ACTION[strategy] === "skip" ? "merge" : STRATEGY_ACTION[strategy];
    const picks = decision?.fields ?? {};
    const patch: ImportUpdate["patch"] = {};
    const filled: string[] = [];
    const replaced: ImportUpdate["replaced"] = [];
    const conflicts: FieldConflict[] = [];
    const fills: MatchReview["fills"] = [];

    for (const f of FILLABLE_FIELDS) {
      const iv = g.row[f];
      const ev = e[f];
      if (isBlank(iv)) continue; // an empty cell never erases anything
      if (isBlank(ev)) {
        fills.push({ field: f, label: FILL_LABELS[f], imported: str(iv) });
        if (action !== "keep" || picks[f] === "imported") {
          patch[f] = iv as string | number;
          filled.push(FILL_LABELS[f]);
        }
        continue;
      }
      if (sameValue(f, ev, iv)) continue;
      const union = f === "social" && action === "merge" ? unionLines(str(ev), str(iv), 500) : null;
      const pick = picks[f];
      const use: FieldConflict["use"] = pick ?? (union ? "merged" : action === "replace" ? "imported" : "existing");
      conflicts.push({ field: f, label: FILL_LABELS[f], existing: str(ev), imported: str(iv), use });
      if (use === "imported" || (use === "merged" && union)) {
        const to = use === "merged" ? union! : (iv as string | number);
        patch[f] = to;
        replaced.push({ label: FILL_LABELS[f], from: str(ev), to: str(to) });
      }
    }

    const notesMode = decision?.notes ?? defaultNotesMode;
    const n = mergeNotes(e.notes, g.row.notes, notesMode);

    plan.reviews.push({
      line: primary,
      contactId: e.id,
      existingName: e.name,
      importedName: g.row.name,
      matchedBy: g.matchedBy,
      action,
      conflicts,
      fills,
      notes: { mode: notesMode, existing: normalizeNotes(e.notes), imported: normalizeNotes(g.row.notes), result: n.change },
      combined: g.lines.slice(1),
    });

    const changes = [...filled.map((l) => `filled ${l}`), ...replaced.map((x) => `replaced ${x.label}`), ...(n.change ? [`notes ${n.change}`] : [])];
    if (!changes.length) {
      result(primary, g.row.name, "unchanged", "Already in Grove, nothing new", { contactId: e.id });
      continue;
    }
    plan.updates.push({
      id: e.id,
      name: e.name,
      line: primary,
      lines: g.lines,
      patch,
      ...(n.change ? { notes: n.notes ?? "" } : {}),
      notesChange: n.change,
      previousNotes: e.notes ?? null,
      filled,
      replaced,
      expectedUpdatedAt: e.updatedAt ?? null,
    });
    const said = changes.join(", ");
    result(primary, g.row.name, "updated", said.charAt(0).toUpperCase() + said.slice(1), { contactId: e.id });
  }

  plan.rows.sort((a, b) => a.line - b.line);
  return plan;
}

/** Counts per outcome. They always add up to rows.length. */
export function countOutcomes(rows: RowResult[]): Record<RowOutcome, number> & { total: number; needsReview: number } {
  const c = { created: 0, updated: 0, unchanged: 0, skipped: 0, failed: 0, total: rows.length, needsReview: 0 };
  for (const r of rows) {
    c[r.outcome] += 1;
    if (r.needsReview) c.needsReview += 1;
  }
  return c;
}

const csvSafe = (v: string) => (/[",\r\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v);

/** A CSV with the original columns plus a "Grove error" column, for fixing failed rows and importing them again. */
export function failedRowsCsv(headers: string[], rows: { values: string[]; error: string }[]): string {
  const lines = [[...headers, "Grove error"].map(csvSafe).join(",")];
  for (const r of rows) lines.push([...headers.map((_, i) => r.values[i] ?? ""), r.error].map(csvSafe).join(","));
  return `${lines.join("\r\n")}\r\n`;
}

/**
 * The starting tasks for one imported record. Reuses the cadence engine:
 * - Stages that start a cadence: Day 1 is the created date and the next step is
 *   never due before today. If the lead is STALE_IMPORT_DAYS or more old, it gets
 *   one decide task due today instead of a burst of overdue follow-ups.
 * - Every other stage: the engine's normal entry behavior from today
 *   (client check-ins, resurface reminders, clearing).
 * - A "Next follow-up" date from the sheet adds one reminder on that day, unless the stage clears tasks.
 */
export function importStartEffects(args: {
  contact: ContactState;
  stage: StageDef;
  steps: CadenceStepDef[];
  createdOn: Ymd;
  today: Ymd;
  followUpOn?: Ymd | null;
}): Effects {
  const fx = baseImportEffects(args);
  // Stages that clear tasks (Do Not Contact, Recycle Bin) never get a follow-up reminder.
  if (args.followUpOn && !args.stage.clearsTasks) fx.createTasks.push(followUpReminder(args.followUpOn, args.contact.ownerId));
  return fx;
}

/** The reminder made from a "Next follow-up" column. */
export function followUpReminder(dueDate: Ymd, ownerId: string): NewTask {
  return { kind: "manual", channel: null, title: FOLLOW_UP_TITLE, dueDate, cadenceStepId: null, ownerId };
}
export const FOLLOW_UP_TITLE = "Follow up (from import)";

function baseImportEffects(args: { contact: ContactState; stage: StageDef; steps: CadenceStepDef[]; createdOn: Ymd; today: Ymd }): Effects {
  const { contact, stage, steps, createdOn, today } = args;
  if (stage.cadenceBehavior === "start") {
    if (diffDays(today, createdOn) >= STALE_IMPORT_DAYS) {
      return {
        createTasks: [decideTask(today, contact.ownerId)],
        cancelTaskIds: [],
        contactPatch: { cadenceActive: false, cadenceDone: [], cadenceStartedOn: createdOn },
        activities: [],
        message: "Older lead. Decide: recycle or do not contact.",
      };
    }
    return onCreate(contact, stage, steps, today, createdOn);
  }
  return onCreate(contact, stage, steps, today);
}

/** Splits a list into chunks for batched inserts. */
export function chunk<T>(list: T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < list.length; i += size) out.push(list.slice(i, i + size));
  return out;
}


// ---------- Template ----------

const TEMPLATE_EXAMPLE: Partial<Record<ImportField, string>> = {
  name: "Sample Coffee Co",
  niche: "Coffee shop",
  website: "samplecoffee.example",
  social: "instagram.com/samplecoffee",
  address: "1234 Main St, Everett, WA 98201",
  source: "Walk-in",
  notes: "Open to a new site after the holidays",
  contactName: "Alex Kim",
  contactRole: "Owner",
  phone: "(425) 555-0100",
  email: "alex@samplecoffee.example",
  stage: "New Lead",
  createdDate: "2026-11-01",
  checkinDays: "Monthly",
};

const csvCell = (v: string) => (/[",\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v);

/** A blank sheet with one column per Grove field and one example row. Its headers match themselves on import. */
export function importTemplateCsv(): string {
  const fields = IMPORT_FIELDS.filter((f) => f.key !== "skip");
  const header = fields.map((f) => csvCell(f.label)).join(",");
  const example = fields.map((f) => csvCell(TEMPLATE_EXAMPLE[f.key] ?? "")).join(",");
  return `${header}\r\n${example}\r\n`;
}
