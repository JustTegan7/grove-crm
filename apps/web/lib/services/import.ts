import "server-only";
import Papa from "papaparse";
import { uuidv7 } from "uuidv7";
import { and, eq, isNull, lt, or, sql } from "drizzle-orm";
import { activities, contacts, tasks, workspaces } from "@grove/db";
import {
  IMPORT_MAX_BYTES,
  IMPORT_MAX_ROWS,
  IMPORT_PREVIEW_ROWS,
  chunk,
  countOutcomes,
  distinctValues,
  guessMapping,
  guessMember,
  guessStage,
  importOptionsInput,
  importStartEffects,
  isSensitiveHeader,
  planImport,
  type ParsedImportOptions,
  type ImportPlan,
  type ImportUpdate,
  type RowResult,
} from "@grove/core";
import { db } from "../db";
import { requireRole, type Ctx } from "./ctx";
import { loadMembers, loadStages, loadSteps } from "./workspace";

const BATCH = 100;

export class ImportError extends Error {}

interface Parsed {
  headers: string[];
  /** One per spreadsheet row after the header, blank rows inside the file included, so row numbers match the sheet. */
  rows: Record<string, string>[];
}

/** Reads the upload in memory. The raw file is never stored. */
export async function parseCsv(file: unknown): Promise<Parsed> {
  if (!(file instanceof File) || file.size === 0) throw new ImportError("Choose a .csv file.");
  if (!file.name.toLowerCase().endsWith(".csv")) throw new ImportError("That is not a .csv file. In Google Sheets use File, Download, Comma separated values.");
  if (file.size > IMPORT_MAX_BYTES) throw new ImportError("That file is over 2 MB. Split it into smaller files.");
  const text = (await file.text()).replace(/^\uFEFF/, "");
  // Blank lines are kept (not skipped) so every row number matches the spreadsheet; core reports them as blank rows.
  const res = Papa.parse<Record<string, unknown>>(text, {
    header: true,
    skipEmptyLines: false,
    transformHeader: (h) => h.trim(),
  });
  const headers = (res.meta.fields ?? []).filter((h) => h !== "");
  if (!headers.length) throw new ImportError("We could not find a header row in that file.");
  // Only the named columns, always as text (extra cells on a long row are ignored instead of crashing).
  const rows = res.data.map((r) => Object.fromEntries(headers.map((h) => [h, typeof r[h] === "string" ? (r[h] as string) : ""])));
  const isBlank = (r: Record<string, string>) => Object.values(r).every((v) => !v.trim());
  while (rows.length && isBlank(rows[rows.length - 1])) rows.pop(); // trailing empty lines are not rows
  if (rows.length > IMPORT_MAX_ROWS) throw new ImportError(`That file has more than ${IMPORT_MAX_ROWS} rows. Split it into smaller files.`);
  return { headers, rows };
}

function canImport(ctx: Ctx) {
  requireRole(ctx, ["owner", "manager"]);
}

const SAMPLE_COUNT = 3;
const SAMPLE_CHARS = 40;

/** Up to three different example values per column, so people can see what a column holds while matching it. */
function samplesOf(headers: string[], rows: Record<string, string>[]): string[][] {
  return headers.map((h) => {
    if (isSensitiveHeader(h)) return []; // never echo financing or credit data back
    const seen: string[] = [];
    for (const r of rows) {
      const raw = (r[h] ?? "").trim();
      const v = raw.length > SAMPLE_CHARS ? `${raw.slice(0, SAMPLE_CHARS)}...` : raw;
      if (v && !seen.includes(v)) seen.push(v);
      if (seen.length >= SAMPLE_COUNT) break;
    }
    return seen;
  });
}

/** Step 1: headers, guessed fields, example values and which columns look sensitive. */
export async function analyzeImport(ctx: Ctx, file: unknown) {
  canImport(ctx);
  const { headers, rows } = await parseCsv(file);
  return {
    headers,
    mapping: guessMapping(headers),
    samples: samplesOf(headers, rows),
    sensitive: headers.filter(isSensitiveHeader),
    rowCount: rows.length,
  };
}

async function loadContext(ctx: Ctx, raw: unknown) {
  const options = importOptionsInput.parse(raw);
  const [stages, steps, members, existing] = await Promise.all([
    loadStages(ctx.workspace.id),
    loadSteps(ctx.workspace.id),
    loadMembers(ctx.workspace.id),
    db()
      .select({
        id: contacts.id,
        name: contacts.name,
        phone: contacts.phone,
        notes: contacts.notes,
        niche: contacts.niche,
        contactName: contacts.contactName,
        contactRole: contacts.contactRole,
        email: contacts.email,
        website: contacts.website,
        social: contacts.social,
        address: contacts.address,
        source: contacts.source,
        siteUrl: contacts.siteUrl,
        tier: contacts.tier,
        launchDate: contacts.launchDate,
        checkinDays: contacts.checkinFrequencyDays,
        // As text, so a write can check the business was not changed since it was read (microseconds included).
        updatedAt: sql<string>`${contacts.updatedAt}::text`,
      })
      .from(contacts)
      .where(and(eq(contacts.workspaceId, ctx.workspace.id), isNull(contacts.deletedAt))),
  ]);
  if (!members.some((m) => m.id === options.defaultOwnerId)) throw new ImportError("That owner is not on this team.");
  if (!stages.some((s) => s.id === options.defaultStageId)) throw new ImportError("Pick a default stage.");
  for (const v of Object.values(options.stageMap)) {
    if (v && !stages.some((s) => s.id === v)) throw new ImportError("One of the stage choices is not in this workspace.");
  }
  for (const v of Object.values(options.ownerMap)) {
    if (v && !members.some((m) => m.id === v)) throw new ImportError("One of the people picked is not on this team.");
  }
  return { options, stages, steps, members, existing };
}

function columnOf(parsed: Parsed, options: ParsedImportOptions, field: "stage" | "owner") {
  const i = options.mapping.indexOf(field);
  return i >= 0 ? parsed.headers[i] ?? null : null;
}

/** Fills in auto-matched stages for any CSV stage value the person has not mapped yet. */
function resolveStageMap(parsed: Parsed, options: ParsedImportOptions, stages: Awaited<ReturnType<typeof loadStages>>) {
  const values = distinctValues(parsed.rows, columnOf(parsed, options, "stage"));
  const stageMap: Record<string, string> = {};
  for (const v of values) {
    const k = v.toLowerCase();
    stageMap[k] = k in options.stageMap ? options.stageMap[k] : guessStage(v, stages);
  }
  return { values, stageMap };
}

/** Same idea for the "Assigned to" column: auto-match teammates by email or name. */
function resolveOwnerMap(parsed: Parsed, options: ParsedImportOptions, members: Awaited<ReturnType<typeof loadMembers>>) {
  const values = distinctValues(parsed.rows, columnOf(parsed, options, "owner"));
  const ownerMap: Record<string, string> = {};
  for (const v of values) {
    const k = v.toLowerCase();
    ownerMap[k] = k in options.ownerMap ? options.ownerMap[k] : guessMember(v, members);
  }
  return { values, ownerMap };
}

function buildPlan(ctx: Ctx, parsed: Parsed, c: Awaited<ReturnType<typeof loadContext>>) {
  if (!c.options.mapping.includes("name")) throw new ImportError("Pick which column is the business name.");
  const { values, stageMap } = resolveStageMap(parsed, c.options, c.stages);
  const owners = resolveOwnerMap(parsed, c.options, c.members);
  const plan: ImportPlan = planImport({
    headers: parsed.headers,
    rows: parsed.rows,
    options: { ...c.options, stageMap, ownerMap: owners.ownerMap },
    stages: c.stages,
    existing: c.existing,
    today: ctx.today,
    memberIds: c.members.map((m) => m.id),
  });
  return { plan, values, stageMap, ownerValues: owners.values, ownerMap: owners.ownerMap };
}

const PREVIEW_LIST = 500;
const NOTE_PREVIEW = 600;
const clip = (v: string, n = NOTE_PREVIEW) => (v.length > n ? `${v.slice(0, n)}...` : v);

/** Original cells of each failed row, for the "download failed rows" file. */
function failuresOf(parsed: Parsed, rows: RowResult[]) {
  return rows
    .filter((r) => r.outcome === "failed")
    .map((r) => {
      const src = parsed.rows[r.line - 2] ?? {};
      return { line: r.line, name: r.name, error: r.reason, values: parsed.headers.map((h) => (isSensitiveHeader(h) ? "" : src[h] ?? "")) };
    });
}

/** Steps 3 to 5: the dry run. Nothing is written. Counts come from one outcome per row, so they always add up. */
export async function previewImport(ctx: Ctx, file: unknown, rawOptions: unknown) {
  canImport(ctx);
  const parsed = await parseCsv(file);
  const c = await loadContext(ctx, rawOptions);
  const { plan, values, stageMap, ownerValues, ownerMap } = buildPlan(ctx, parsed, c);
  const stageLabel = (id: string) => c.stages.find((s) => s.id === id)?.label ?? "";
  const ownerName = (id: string) => c.members.find((m) => m.id === id)?.name ?? "";
  const followUps = plan.create.filter((r) => r.followUpOn && !c.stages.find((s) => s.id === r.stageId)?.clearsTasks).length;
  // Matches with conflicts first, so the ones that need a look are on top.
  const reviews = [...plan.reviews].sort((a, b) => Number(b.conflicts.length > 0) - Number(a.conflicts.length > 0) || a.line - b.line);
  return {
    counts: { ...countOutcomes(plan.rows), followUps, matches: plan.reviews.length, conflicts: plan.reviews.filter((r) => r.conflicts.length).length },
    sample: plan.create.slice(0, IMPORT_PREVIEW_ROWS).map((r) => ({
      line: r.line,
      name: r.name,
      contactName: r.contactName,
      contactRole: r.contactRole,
      phone: r.phone,
      email: r.email,
      stage: stageLabel(r.stageId),
      owner: ownerName(r.ownerId),
      tier: r.tier,
      createdOn: r.createdOn,
      followUpOn: r.followUpOn,
    })),
    reviews: reviews.slice(0, PREVIEW_LIST).map((r) => ({ ...r, notes: { ...r.notes, existing: clip(r.notes.existing), imported: clip(r.notes.imported) } })),
    ambiguous: plan.ambiguous.slice(0, PREVIEW_LIST),
    issues: plan.rows.filter((r) => r.outcome === "skipped" || r.outcome === "failed").slice(0, PREVIEW_LIST),
    failures: failuresOf(parsed, plan.rows),
    headers: parsed.headers,
    stageValues: values.map((v) => ({ value: v, stageId: stageMap[v.toLowerCase()] ?? "" })),
    ownerValues: ownerValues.map((v) => ({ value: v, memberId: ownerMap[v.toLowerCase()] ?? "" })),
  };
}

const LOCK_MINUTES = 10;

/** One import at a time per workspace. A lock older than 10 minutes is from a crashed import and is taken over. */
async function lockImports(ctx: Ctx) {
  const got = await db()
    .update(workspaces)
    .set({ importStartedAt: new Date(), updatedAt: sql`${workspaces.updatedAt}` })
    .where(and(eq(workspaces.id, ctx.workspace.id), or(isNull(workspaces.importStartedAt), lt(workspaces.importStartedAt, new Date(Date.now() - LOCK_MINUTES * 60_000)))))
    .returning({ id: workspaces.id });
  if (!got.length) throw new ImportError("Another import is running in this workspace. Try again in a minute.");
}

async function unlockImports(ctx: Ctx) {
  await db().update(workspaces).set({ importStartedAt: null, updatedAt: sql`${workspaces.updatedAt}` }).where(eq(workspaces.id, ctx.workspace.id));
}

/** What the activity log says changed on an existing business, with old values so nothing is lost. */
export function updateNote(u: ImportUpdate): string {
  const lines: string[] = [];
  const filled = u.filled.filter((l) => l !== "Notes");
  if (filled.length) lines.push(`Import filled in: ${filled.join(", ")}`);
  for (const r of u.replaced) lines.push(`Import changed ${r.label}: "${clip(r.from, 300)}" to "${clip(r.to, 300)}"`);
  if (u.notesChange === "filled") lines.push("Import added notes");
  if (u.notesChange === "appended") lines.push("Import added new notes under the existing ones");
  if (u.notesChange === "replaced") lines.push(`Import replaced the notes. Previous notes:\n${clip(u.previousNotes ?? "", 8000)}`);
  return lines.join("\n");
}

const SAVE_FAILED = "Could not save this row. Download the failed rows and import them again.";

/** Step 6: the real import. Locks the workspace, re-plans against fresh data, then writes in batches of 100. */
export async function importContacts(ctx: Ctx, file: unknown, rawOptions: unknown) {
  canImport(ctx);
  const parsed = await parseCsv(file);
  await lockImports(ctx);
  try {
    // Planned after taking the lock, so a second import (or a double click) sees what the first one saved.
    const c = await loadContext(ctx, rawOptions);
    const { plan } = buildPlan(ctx, parsed, c);
    if (plan.ambiguous.length) {
      throw new ImportError(`${plan.ambiguous.length} ${plan.ambiguous.length === 1 ? "row might be a business" : "rows might be businesses"} already in Grove. Choose what to do with them on the review step.`);
    }
    const results = new Map(plan.rows.map((r) => [r.line, { ...r }]));
    const fail = (lines: number[], reason: string) => {
      for (const l of lines) {
        const r = results.get(l);
        if (r) Object.assign(r, { outcome: "failed", reason, contactId: undefined });
      }
    };

    const d = db();
    const now = new Date();

    for (const group of chunk(plan.create, BATCH)) {
      const contactRows: (typeof contacts.$inferInsert)[] = [];
      const taskRows: (typeof tasks.$inferInsert)[] = [];
      const activityRows: (typeof activities.$inferInsert)[] = [];
      const ids = new Map<number, string>();

      for (const r of group) {
        const id = uuidv7();
        ids.set(r.line, id);
        const stage = c.stages.find((s) => s.id === r.stageId)!;
        const fx = importStartEffects({
          contact: { id, ownerId: r.ownerId, stageId: stage.id, cadenceActive: false, cadenceDone: [], cadenceStartedOn: null, checkinFrequencyDays: r.checkinDays },
          stage,
          steps: c.steps,
          createdOn: r.createdOn,
          today: ctx.today,
          followUpOn: r.followUpOn,
        });
        contactRows.push({
          id,
          workspaceId: ctx.workspace.id,
          name: r.name,
          niche: r.niche,
          source: r.source,
          contactName: r.contactName,
          contactRole: r.contactRole,
          phone: r.phone,
          email: r.email,
          website: r.website,
          social: r.social,
          address: r.address,
          notes: r.notes,
          tier: r.tier,
          siteUrl: r.siteUrl,
          launchDate: r.launchDate,
          checkinFrequencyDays: r.checkinDays,
          stageId: stage.id,
          ownerId: r.ownerId,
          createdBy: ctx.userId,
          // Day-level created date from the sheet. Noon UTC keeps it on the same day in US time zones.
          createdAt: new Date(`${r.createdOn}T12:00:00Z`),
          stageChangedAt: now,
          // Last contacted from the sheet when there is one. Noon UTC for the same reason as createdAt.
          lastActivityAt: r.lastContactedOn ? new Date(`${r.lastContactedOn}T12:00:00Z`) : now,
          cadenceActive: fx.contactPatch.cadenceActive ?? false,
          cadenceDone: fx.contactPatch.cadenceDone ?? [],
          cadenceStartedOn: fx.contactPatch.cadenceStartedOn ?? null,
        });
        for (const t of fx.createTasks) taskRows.push({ ...t, workspaceId: ctx.workspace.id, contactId: id, createdBy: ctx.userId });
        activityRows.push({ workspaceId: ctx.workspace.id, contactId: id, type: "system", action: "lead.imported", origin: "human", body: "Imported from CSV", actorId: ctx.userId });
        for (const a of fx.activities) activityRows.push({ ...a, origin: "human", workspaceId: ctx.workspace.id, contactId: id, actorId: ctx.userId });
      }

      const queries: unknown[] = [d.insert(contacts).values(contactRows)];
      if (taskRows.length) queries.push(d.insert(tasks).values(taskRows));
      queries.push(d.insert(activities).values(activityRows));
      try {
        // One Neon batch per 100 rows: a batch is one transaction, so a group lands whole or not at all.
        await d.batch(queries as unknown as Parameters<typeof d.batch>[0]);
        for (const r of group) {
          const res = results.get(r.line);
          if (res) res.contactId = ids.get(r.line);
        }
      } catch (e) {
        console.error("import batch failed", e);
        fail(group.flatMap((r) => [r.line, ...(r.combined ?? [])]), SAVE_FAILED);
      }
    }

    // Businesses already in Grove. Each write checks the business was not changed since it was read.
    for (const group of chunk(plan.updates, BATCH)) {
      try {
        const updates = group.map((u) => {
          const { checkinDays, ...rest } = u.patch;
          const set: Partial<typeof contacts.$inferInsert> = { ...(rest as Partial<typeof contacts.$inferInsert>), updatedAt: now };
          if (checkinDays != null) set.checkinFrequencyDays = Number(checkinDays);
          if (u.notes !== undefined) set.notes = u.notes;
          const where = [eq(contacts.id, u.id), eq(contacts.workspaceId, ctx.workspace.id), isNull(contacts.deletedAt)];
          if (u.expectedUpdatedAt) where.push(sql`${contacts.updatedAt} = ${u.expectedUpdatedAt}::timestamptz`);
          return d.update(contacts).set(set).where(and(...where)).returning({ id: contacts.id });
        });
        const out = (await d.batch(updates as unknown as Parameters<typeof d.batch>[0])) as unknown as { id: string }[][];
        const saved = group.filter((u, i) => (out[i] ?? []).length > 0);
        for (const u of group) if (!saved.includes(u)) fail(u.lines, "This business changed in Grove while importing. Import again to pick up the change.");
        if (saved.length) {
          await d.insert(activities).values(saved.map((u) => ({ workspaceId: ctx.workspace.id, contactId: u.id, type: "system" as const, origin: "human", body: updateNote(u), actorId: ctx.userId })));
        }
      } catch (e) {
        console.error("import update batch failed", e);
        fail(group.flatMap((u) => u.lines), SAVE_FAILED);
      }
    }

    const rows = [...results.values()].sort((a, b) => a.line - b.line);
    const counts = countOutcomes(rows);
    const parts = [`${counts.created} new`, `${counts.updated} updated`];
    if (counts.unchanged) parts.push(`${counts.unchanged} unchanged`);
    if (counts.skipped) parts.push(`${counts.skipped} skipped`);
    if (counts.failed) parts.push(`${counts.failed} failed`);
    return {
      counts,
      rows,
      failures: failuresOf(parsed, rows),
      headers: parsed.headers,
      message: `${counts.total} ${counts.total === 1 ? "row" : "rows"}: ${parts.join(", ")}.`,
    };
  } finally {
    await unlockImports(ctx).catch((e) => console.error("import unlock failed", e));
  }
}
