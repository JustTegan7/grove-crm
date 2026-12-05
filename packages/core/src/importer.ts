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
  /** Duplicates fill in fields that are empty on the business already in Grove (on unless false). Nothing is overwritten. */
  fillDuplicates: z.boolean().optional(),
});
export type ImportOptions = z.infer<typeof importOptionsInput>;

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
}

/** Fields a duplicate row may fill in when they are empty on the business already in Grove. */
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

/** A business already in Grove. Only id, name and phone are needed to spot duplicates; the rest lets duplicates fill blanks. */
export type ExistingContact = { id?: string; name: string; phone: string | null; notes?: string | null } & Partial<Record<FillableField, string | number | null>>;

export interface ImportUpdate {
  id: string;
  name: string;
  /** Only fields that were empty before. */
  patch: Partial<Record<FillableField, string | number>>;
  /** Text to add under the existing notes. */
  addNotes: string[];
  filled: string[];
}

export interface ImportPlan {
  create: ImportRow[];
  /** Existing businesses that duplicates fill in. */
  updates: ImportUpdate[];
  duplicates: { line: number; name: string; reason: string; filled: string[] }[];
  errors: { line: number; error: string }[];
}

const isBlank = (v: unknown) => v == null || (typeof v === "string" && !v.trim());

/**
 * Copies values from a duplicate row into empty fields of the target. Never overwrites.
 * Notes are added unless the target already contains that text. Returns the labels filled.
 */
export function fillBlanks(target: Record<string, unknown>, row: ImportRow, notesKey: "notes" | "addNotes"): string[] {
  const filled: string[] = [];
  for (const f of FILLABLE_FIELDS) {
    const v = row[f];
    if (!isBlank(v) && isBlank(target[f])) {
      target[f] = v;
      filled.push(FILL_LABELS[f]);
    }
  }
  const note = row.notes?.trim();
  if (note) {
    const have = notesKey === "notes" ? String(target.notes ?? "") : [String(target.notes ?? ""), ...((target.addNotes as string[]) ?? [])].join("\n");
    if (!have.includes(note)) {
      if (notesKey === "notes") target.notes = [target.notes, note].filter(Boolean).join("\n").slice(0, 10000);
      else target.addNotes = [...((target.addNotes as string[]) ?? []), note];
      filled.push(FILL_LABELS.notes);
    }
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

/**
 * Turns parsed CSV rows into a plan: what gets created, what is a duplicate,
 * and what has errors. Duplicates are checked against existing contacts and
 * earlier rows in the same file. `line` is the spreadsheet row number (header is row 1).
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
  const { headers, rows, options, stages, existing, today, memberIds } = args;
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
  // Every column mapped to Notes. With more than one, each value is labeled with its column name.
  // Every column mapped to Contact name (like First name and Last name), joined with a space in file order.
  const contactNameHeaders = headers.filter((h, i) => options.mapping[i] === "contactName" && h !== undefined && !isSensitiveHeader(h));
  const contactNameOf = (r: Record<string, string>) =>
    contactNameHeaders.map((h) => (r[h] ?? "").trim()).filter(Boolean).join(" ");
  // Every column mapped to Address (Street, City, State, Zip), joined with commas in file order.
  const addressHeaders = headers.filter((h, i) => options.mapping[i] === "address" && h !== undefined && !isSensitiveHeader(h));
  const addressOf = (r: Record<string, string>) =>
    addressHeaders.map((h) => (r[h] ?? "").trim()).filter(Boolean).join(", ");
  const noteHeaders = headers.filter((h, i) => options.mapping[i] === "notes" && h !== undefined && !isSensitiveHeader(h));
  const notesOf = (r: Record<string, string>) => {
    const parts = noteHeaders.map((h) => [h, (r[h] ?? "").trim()] as const).filter(([, v]) => v);
    if (noteHeaders.length <= 1) return parts[0]?.[1] ?? "";
    return parts.map(([h, v]) => `${h}: ${v}`).join("\n");
  };

  // Where each name and phone already lives: an existing business (working copy) or a row created earlier in this file.
  type Target = { kind: "existing"; rec: Record<string, unknown> & { id?: string; name: string } } | { kind: "file"; row: ImportRow };
  const byName = new Map<string, Target>();
  const byPhone = new Map<string, Target>();
  for (const e of existing) {
    const t: Target = { kind: "existing", rec: { ...e } };
    const n = normalizeName(e.name);
    if (!byName.has(n)) byName.set(n, t);
    const ph = normalizePhone(e.phone);
    if (ph.length >= 7 && !byPhone.has(ph)) byPhone.set(ph, t);
  }
  const updates = new Map<string, ImportUpdate>();
  const plan: ImportPlan = { create: [], updates: [], duplicates: [], errors: [] };

  rows.forEach((r, i) => {
    const line = i + 2;
    if (Object.values(r).every((v) => !(v ?? "").trim())) return; // blank line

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
      notes: notesOf(r),
      siteUrl: get(r, "siteUrl"),
    });
    if (!parsed.success) {
      plan.errors.push({ line, error: parsed.error.issues[0]?.message ?? "Check this row." });
      return;
    }
    const v = parsed.data;

    const launchRaw = get(r, "launchDate");
    const launchDate = parseDay(launchRaw);
    if (launchRaw && !launchDate) {
      plan.errors.push({ line, error: `Launch date "${launchRaw}" is not a date` });
      return;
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

    const nameKey = normalizeName(v.name);
    const phoneKey = normalizePhone(v.phone);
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
      notes: extraNotes.length ? [v.notes, ...extraNotes].filter(Boolean).join("\n").slice(0, 10000) : v.notes,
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

    const byNameHit = byName.get(nameKey);
    const hit = byNameHit ?? (phoneKey.length >= 7 ? byPhone.get(phoneKey) : undefined);
    if (hit) {
      let filled: string[] = [];
      if (options.fillDuplicates !== false) {
        if (hit.kind === "file") {
          filled = fillBlanks(hit.row as unknown as Record<string, unknown>, row, "notes");
        } else if (hit.rec.id) {
          const id = hit.rec.id;
          const u = updates.get(id) ?? { id, name: hit.rec.name, patch: {}, addNotes: [], filled: [] };
          const before = new Set(FILLABLE_FIELDS.filter((f) => !isBlank(hit.rec[f])));
          const work: Record<string, unknown> = { ...hit.rec, addNotes: u.addNotes };
          filled = fillBlanks(work, row, "addNotes");
          for (const f of FILLABLE_FIELDS) if (!before.has(f) && !isBlank(work[f])) {
            u.patch[f] = work[f] as string | number;
            hit.rec[f] = work[f];
          }
          u.addNotes = work.addNotes as string[];
          u.filled = [...new Set([...u.filled, ...filled])];
          if (filled.length) updates.set(id, u);
        }
        // A phone filled in on a business also counts for later rows.
        const ph = normalizePhone(hit.kind === "file" ? hit.row.phone : (hit.rec.phone as string | null));
        if (ph.length >= 7 && !byPhone.has(ph)) byPhone.set(ph, hit);
      }
      plan.duplicates.push({ line, name: v.name, reason: byNameHit ? "Same business name" : "Same phone", filled });
      return;
    }
    const t: Target = { kind: "file", row };
    byName.set(nameKey, t);
    if (phoneKey.length >= 7) byPhone.set(phoneKey, t);
    plan.create.push(row);
  });
  plan.updates = [...updates.values()];
  return plan;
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
