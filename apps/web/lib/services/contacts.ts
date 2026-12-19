import "server-only";
import { and, asc, desc, eq, ilike, isNotNull, isNull, or, sql, type AnyColumn, type SQL } from "drizzle-orm";
import { activities, contacts, tasks, user } from "@grove/db";
import {
  addDays,
  claimTask,
  assignOwnerInput,
  createContactInput,
  checkOccurredOn,
  dedupeKeys,
  idInput,
  logActivityInput,
  moveStageInput,
  normalizeName,
  normalizePhone,
  onCreate,
  onReplied,
  onStageChange,
  updateContactInput,
  type CreateContactInput,
  type LeadFilters,
  type MissingField,
  UNCLAIMED_OWNER,
} from "@grove/core";
import { z } from "zod";
import { db } from "../db";
import { canSeeAll, requireRole, type Ctx } from "./ctx";
import { activityRow, applyEffects, openTasksFor, toState } from "./effects";
import { onSelectionChanged, onSigned } from "./workflows";
import { loadMembers, loadStages, loadSteps } from "./workspace";
import { makeUndo, snapshot, undoForEffects } from "./undo";

export class NotFoundError extends Error {}

/** Rows this member may see. Hidden rows are treated as not found so their existence is not revealed. */
export function visibleContacts(ctx: Ctx) {
  return canSeeAll(ctx) ? undefined : or(eq(contacts.ownerId, ctx.userId), eq(contacts.unclaimed, true));
}

async function getRow(ctx: Ctx, id: string) {
  const [row] = await db()
    .select()
    .from(contacts)
    .where(and(eq(contacts.id, id), eq(contacts.workspaceId, ctx.workspace.id), isNull(contacts.deletedAt), visibleContacts(ctx)));
  if (!row) throw new NotFoundError("That business was not found.");
  return row;
}

async function ensureMember(ctx: Ctx, userId: string) {
  const members = await loadMembers(ctx.workspace.id);
  if (!members.some((m) => m.id === userId)) throw new Error("That person is not on this team.");
}

const nextDue = sql<string | null>`(select min(t.due_date)::text from tasks t where t.contact_id = "contacts"."id" and t.done_at is null and t.deleted_at is null)`;

const blank = (col: AnyColumn) => sql`coalesce(trim(${col}), '') = ''`;

const missingCond: Record<MissingField, SQL> = {
  address: blank(contacts.address),
  phone: blank(contacts.phone),
  email: blank(contacts.email),
  contactName: blank(contacts.contactName),
  website: sql`(${blank(contacts.website)} and ${blank(contacts.siteUrl)})`,
  social: blank(contacts.social),
  reach: sql`(${blank(contacts.phone)} and ${blank(contacts.email)} and ${blank(contacts.social)})`,
};

const pinNotFound = sql`(${contacts.address} is not null and ${contacts.geocodedAddress} = ${contacts.address} and ${contacts.lat} is null)`;

/** Visible, not deleted rows in this workspace. */
function baseConds(ctx: Ctx) {
  return [eq(contacts.workspaceId, ctx.workspace.id), isNull(contacts.deletedAt), visibleContacts(ctx)];
}

export async function listContacts(ctx: Ctx, f: Partial<LeadFilters> = {}) {
  const conds = baseConds(ctx);
  if (f.q) {
    const q = `%${f.q.replace(/[%_]/g, "")}%`;
    conds.push(or(ilike(contacts.name, q), ilike(contacts.niche, q), ilike(contacts.contactName, q), ilike(contacts.phone, q), ilike(contacts.email, q), ilike(contacts.address, q))!);
  }
  if (f.stageId) conds.push(eq(contacts.stageId, f.stageId));
  if (f.ownerId === UNCLAIMED_OWNER) conds.push(eq(contacts.unclaimed, true));
  else if (f.ownerId) conds.push(and(eq(contacts.ownerId, f.ownerId), eq(contacts.unclaimed, false))!);
  if (f.city) conds.push(eq(contacts.city, f.city));
  if (f.tier) conds.push(eq(contacts.tier, f.tier));
  if (f.missing?.length) {
    const parts = f.missing.map((m) => missingCond[m]);
    conds.push(f.match === "any" ? or(...parts)! : and(...parts)!);
  }
  if (f.pinNotFound) conds.push(pinNotFound);
  if (f.followUp === "none") conds.push(sql`${nextDue} is null`);
  if (f.followUp === "overdue") conds.push(sql`${nextDue} < ${ctx.today}`);
  if (f.followUp === "today") conds.push(sql`${nextDue} = ${ctx.today}`);
  if (f.followUp === "week") conds.push(sql`${nextDue} between ${ctx.today} and ${addDays(ctx.today, 6)}`);
  const ownerName = sql`(select ${user.name} from ${user} where ${user.id} = ${contacts.ownerId})`;
  const order =
    f.sort === "name" ? asc(contacts.name)
    : f.sort === "recent" ? sql`${contacts.createdAt} desc`
    : f.sort === "city" ? sql`${contacts.city} asc nulls last`
    : f.sort === "owner" ? sql`${contacts.unclaimed} desc, ${ownerName} asc`
    : sql`${nextDue} asc nulls last`;
  return db()
    .select({
      id: contacts.id,
      name: contacts.name,
      niche: contacts.niche,
      contactName: contacts.contactName,
      contactRole: contacts.contactRole,
      phone: contacts.phone,
      email: contacts.email,
      address: contacts.address,
      city: contacts.city,
      website: contacts.website,
      siteUrl: contacts.siteUrl,
      social: contacts.social,
      stageId: contacts.stageId,
      ownerId: contacts.ownerId,
      unclaimed: contacts.unclaimed,
      tier: contacts.tier,
      autoEmail: contacts.autoEmail,
      nextDue,
    })
    .from(contacts)
    .where(and(...conds))
    .orderBy(order, asc(contacts.name))
    .limit(500);
}

/** How many visible businesses have each gap, for the filter chip counts. */
export async function countGaps(ctx: Ctx) {
  const n = (cond: SQL) => sql<number>`count(*) filter (where ${cond})::int`;
  const [row] = await db()
    .select({
      total: sql<number>`count(*)::int`,
      address: n(missingCond.address),
      phone: n(missingCond.phone),
      email: n(missingCond.email),
      contactName: n(missingCond.contactName),
      website: n(missingCond.website),
      social: n(missingCond.social),
      reach: n(missingCond.reach),
      pinNotFound: n(pinNotFound),
      overdue: n(sql`${nextDue} < ${ctx.today}`),
      none: n(sql`${nextDue} is null`),
    })
    .from(contacts)
    .where(and(...baseConds(ctx)));
  return row;
}

export async function getContact(ctx: Ctx, id: string) {
  const row = await getRow(ctx, id);
  const [openTasks, history] = await Promise.all([
    db()
      .select()
      .from(tasks)
      .where(and(eq(tasks.contactId, id), eq(tasks.workspaceId, ctx.workspace.id), isNull(tasks.doneAt), isNull(tasks.deletedAt)))
      .orderBy(asc(tasks.dueDate)),
    db()
      .select()
      .from(activities)
      .where(and(eq(activities.contactId, id), eq(activities.workspaceId, ctx.workspace.id), isNull(activities.deletedAt), eq(activities.onTimeline, true)))
      .orderBy(desc(activities.createdAt))
      .limit(100),
  ]);
  return { contact: row, openTasks, history };
}

export async function createContact(ctx: Ctx, raw: CreateContactInput | Record<string, unknown>) {
  const input = createContactInput.parse(raw);
  const [stages, steps] = await Promise.all([loadStages(ctx.workspace.id), loadSteps(ctx.workspace.id)]);
  const stage = (input.stageId && stages.find((s) => s.id === input.stageId)) || stages.find((s) => s.isDefaultNew) || stages[0];
  const ownerId = input.ownerId ?? ctx.userId;
  if (ownerId !== ctx.userId) await ensureMember(ctx, ownerId);

  const [row] = await db()
    .insert(contacts)
    .values({
      workspaceId: ctx.workspace.id,
      name: input.name,
      niche: input.niche,
      source: input.source,
      contactName: input.contactName,
      phone: input.phone,
      email: input.email,
      website: input.website,
      address: input.address,
      stageId: stage.id,
      ownerId,
      createdBy: ctx.userId,
    })
    .returning();

  const fx = onCreate(toState(row), stage, steps, ctx.today);
  fx.activities.unshift({ type: "system", action: "lead.created", body: `Added to ${stage.label}` });
  await applyEffects(ctx, row.id, fx);
  return { id: row.id, message: fx.message || "Business added." };
}

export async function updateContact(ctx: Ctx, raw: unknown) {
  const { id, ...fields } = updateContactInput.parse(raw);
  const row = await getRow(ctx, id);
  const update = db()
    .update(contacts)
    .set(fields)
    .where(and(eq(contacts.id, id), eq(contacts.workspaceId, ctx.workspace.id)));
  // The first time a launch date is set, record the launch. Changing it later is just an edit.
  const launched = !row.launchDate && typeof fields.launchDate === "string" && fields.launchDate;
  // A new package or add-ons can add or remove steps in a running workflow.
  const sameAddOns = fields.addOns === undefined || [...fields.addOns].sort().join("|") === [...row.addOns].sort().join("|");
  const selectionChanged = ("tier" in fields && fields.tier !== row.tier) || !sameAddOns;
  const afterSave = async () => {
    if (!selectionChanged) return "Saved.";
    const note = await onSelectionChanged(ctx, { ...row, tier: "tier" in fields ? (fields.tier ?? null) : row.tier, addOns: fields.addOns ?? row.addOns });
    return note ? `Saved. ${note}` : "Saved.";
  };
  if (!launched) {
    await update;
    return { message: await afterSave() };
  }
  await db().batch([
    update,
    db()
      .insert(activities)
      .values(activityRow(ctx, id, { type: "system", action: "site.launched", body: `Website launched ${launched}`, dedupeKey: dedupeKeys.siteLaunched(id) }))
      .onConflictDoNothing(),
  ]);
  return { message: await afterSave() };
}

export async function moveStage(ctx: Ctx, raw: unknown) {
  const { id, stageId } = moveStageInput.parse(raw);
  const row = await getRow(ctx, id);
  const [stages, steps, openTasks] = await Promise.all([loadStages(ctx.workspace.id), loadSteps(ctx.workspace.id), openTasksFor(ctx, id)]);
  const from = stages.find((s) => s.id === row.stageId);
  const to = stages.find((s) => s.id === stageId);
  if (!from || !to) throw new Error("Unknown stage.");
  const fx = onStageChange({ contact: toState(row), from, to, openTasks, steps, today: ctx.today });
  if (from.id === to.id) return { message: "" };
  // Becoming a client starts onboarding in the fulfillment workflow. Undo takes it back with the stage.
  const wf = await onSigned(ctx, row, from, to);
  if (wf) {
    fx.createTasks.push(...wf.adv.createTasks);
    fx.activities.push(...wf.adv.activities);
    if (wf.adv.createTasks.length) fx.message = `${fx.message} Onboarding started.`.trim();
  }
  const applied = await applyEffects(ctx, id, fx, wf?.extra ?? [], wf?.adv.after ?? []);
  return { message: fx.message, undo: undoForEffects(ctx, row, applied, fx.cancelTaskIds, wf ? { workflow: wf.undo } : {}) };
}

export async function markReplied(ctx: Ctx, raw: unknown) {
  const { id } = idInput.parse(raw);
  const row = await getRow(ctx, id);
  const [stages, steps, openTasks] = await Promise.all([loadStages(ctx.workspace.id), loadSteps(ctx.workspace.id), openTasksFor(ctx, id)]);
  const fx = onReplied({ contact: toState(row), stages, openTasks, steps, today: ctx.today });
  const applied = await applyEffects(ctx, id, fx);
  return { message: fx.message, undo: undoForEffects(ctx, row, applied, fx.cancelTaskIds) };
}

export async function assignOwner(ctx: Ctx, raw: unknown) {
  const { id, ownerId } = assignOwnerInput.parse(raw);
  const row = await getRow(ctx, id);
  await ensureMember(ctx, ownerId);
  const open = await db()
    .select({ id: tasks.id, ownerId: tasks.ownerId })
    .from(tasks)
    .where(and(eq(tasks.contactId, id), eq(tasks.workspaceId, ctx.workspace.id), isNull(tasks.doneAt), isNull(tasks.deletedAt), eq(tasks.followsOwner, true)));
  if (ownerId === row.ownerId && !row.unclaimed) return { message: "Owner updated." };
  const at = new Date();
  const name = (await loadMembers(ctx.workspace.id)).find((m) => m.id === ownerId)?.name ?? "a teammate";
  const events = [
    activityRow(ctx, id, { type: "system", action: "lead.assigned", body: `Assigned to ${name}` }),
    ...open.filter((t) => t.ownerId !== ownerId).map((t) => activityRow(ctx, id, { type: "system", action: "task.reassigned", body: `Task moved to ${name}`, taskId: t.id, onTimeline: false })),
  ];
  await db().batch([
    db().update(contacts).set({ ownerId, unclaimed: false, updatedAt: at }).where(and(eq(contacts.id, id), eq(contacts.workspaceId, ctx.workspace.id))),
    // Open tasks follow the record's owner, except tasks given to a set person (a developer's build, say).
    db()
      .update(tasks)
      .set({ ownerId })
      .where(and(eq(tasks.contactId, id), eq(tasks.workspaceId, ctx.workspace.id), isNull(tasks.doneAt), isNull(tasks.deletedAt), eq(tasks.followsOwner, true))),
    db().insert(activities).values(events),
  ]);
  return {
    message: "Owner updated.",
    undo: makeUndo(ctx, { contactId: id, before: snapshot(row), after: at.toISOString(), taskOwners: open, activityIds: events.map((e) => e.id) }),
  };
}

/**
 * Log something a person did: a call, text, email, visit or meeting, a demo, onboarding or launch. It can be
 * on an earlier day (occurredOn, up to 30 days back) and, with no business, something done outside Grove.
 * A clientId from the app makes a retried request count once.
 */
export async function logActivity(ctx: Ctx, raw: unknown) {
  const input = logActivityInput.parse(raw);
  const bad = checkOccurredOn(input.occurredOn, ctx.today);
  if (bad) throw new Error(bad);
  if (input.contactId) await getRow(ctx, input.contactId);
  const row = {
    ...activityRow(ctx, input.contactId ?? null, {
      type: input.type,
      action: input.action,
      origin: "human",
      body: input.body,
      dedupeKey: input.clientId ? dedupeKeys.manualLog(ctx.userId, input.clientId) : undefined,
      onTimeline: Boolean(input.contactId),
    }),
    // A person logging by hand is always the actor, even when called from an automated context.
    actorId: ctx.userId,
    occurredOn: input.occurredOn ?? null,
  };
  const insert = db().insert(activities).values(row).onConflictDoNothing();
  if (!input.contactId) {
    await insert;
    return { message: "Logged." };
  }
  await db().batch([insert, db().update(contacts).set({ lastActivityAt: new Date() }).where(and(eq(contacts.id, input.contactId), eq(contacts.workspaceId, ctx.workspace.id)))]);
  return { message: "Logged." };
}

export async function deleteContact(ctx: Ctx, raw: unknown) {
  requireRole(ctx, ["owner", "manager"]);
  const { id } = idInput.parse(raw);
  const row = await getRow(ctx, id);
  const live = await db()
    .select({ id: tasks.id })
    .from(tasks)
    .where(and(eq(tasks.contactId, id), eq(tasks.workspaceId, ctx.workspace.id), isNull(tasks.deletedAt)));
  const now = new Date();
  await db().batch([
    db().update(contacts).set({ deletedAt: now, updatedAt: now }).where(and(eq(contacts.id, id), eq(contacts.workspaceId, ctx.workspace.id))),
    db().update(tasks).set({ deletedAt: now }).where(and(eq(tasks.contactId, id), eq(tasks.workspaceId, ctx.workspace.id), isNull(tasks.deletedAt))),
  ]);
  return {
    message: "Business deleted.",
    undo: makeUndo(ctx, { contactId: id, before: snapshot(row), after: now.toISOString(), restoreTaskIds: live.map((t) => t.id) }),
  };
}

export async function stageCounts(ctx: Ctx) {
  return db()
    .select({ stageId: contacts.stageId, count: sql<number>`count(*)::int` })
    .from(contacts)
    .where(and(eq(contacts.workspaceId, ctx.workspace.id), isNull(contacts.deletedAt), visibleContacts(ctx)))
    .groupBy(contacts.stageId);
}

/** Businesses that look like the one about to be added: same name, or same phone digits. */
export async function findDuplicates(ctx: Ctx, raw: unknown) {
  const input = z.object({ name: z.string().max(200).default(""), phone: z.string().max(40).default("") }).parse(raw);
  const name = normalizeName(input.name);
  const phone = normalizePhone(input.phone);
  const conds = [];
  if (name) conds.push(sql`regexp_replace(lower(trim(${contacts.name})), '\s+', ' ', 'g') = ${name}`);
  if (phone.length >= 7) conds.push(sql`right(regexp_replace(coalesce(${contacts.phone}, ''), '\D', '', 'g'), 10) = right(${phone}, 10)`);
  if (!conds.length) return [];
  const rows = await db()
    .select({ id: contacts.id, name: contacts.name, phone: contacts.phone, ownerId: contacts.ownerId })
    .from(contacts)
    .where(and(eq(contacts.workspaceId, ctx.workspace.id), isNull(contacts.deletedAt), or(...conds)))
    .limit(5);
  // A match that belongs to someone else, in a private workspace, is reported without its name or a link.
  return rows.map((r) => {
    const reason = normalizeName(r.name) === name ? "same name" : "same phone";
    const hidden = !canSeeAll(ctx) && r.ownerId !== ctx.userId;
    return { id: hidden ? `hidden-${r.id.slice(0, 8)}` : r.id, name: hidden ? "A teammate's business" : r.name, reason, hidden };
  });
}

/** Website demo requests nobody has claimed yet, oldest first. Every member sees them. */
export async function listUnclaimed(ctx: Ctx) {
  return db()
    .select({ id: contacts.id, name: contacts.name, contactName: contacts.contactName, source: contacts.source, createdAt: contacts.createdAt })
    .from(contacts)
    .where(and(eq(contacts.workspaceId, ctx.workspace.id), eq(contacts.unclaimed, true), isNull(contacts.deletedAt)))
    .orderBy(asc(contacts.createdAt))
    .limit(50);
}

/** First one wins: the claimer becomes the owner, open tasks follow, and they get a task due today. */
export async function claimContact(ctx: Ctx, raw: unknown) {
  const { id } = idInput.parse(raw);
  const [row] = await db()
    .update(contacts)
    .set({ unclaimed: false, ownerId: ctx.userId, updatedAt: new Date() })
    .where(and(eq(contacts.id, id), eq(contacts.workspaceId, ctx.workspace.id), eq(contacts.unclaimed, true), isNull(contacts.deletedAt)))
    .returning();
  if (!row) throw new Error("Someone already claimed this lead.");
  const open = await openTasksFor(ctx, id);
  const fx = {
    createTasks: open.length ? [] : [claimTask(row, ctx.userId, ctx.today)],
    cancelTaskIds: [],
    contactPatch: {},
    activities: [
      { type: "system" as const, action: "lead.claimed", body: `Claimed by ${ctx.name}` },
      ...open.map((t) => ({ type: "system" as const, action: "task.reassigned", body: `Task moved to ${ctx.name}`, taskId: t.id, onTimeline: false })),
    ],
    message: "Lead claimed. It is yours.",
  };
  await applyEffects(ctx, id, fx, [
    db()
      .update(tasks)
      .set({ ownerId: ctx.userId })
      .where(and(eq(tasks.contactId, id), eq(tasks.workspaceId, ctx.workspace.id), isNull(tasks.doneAt), isNull(tasks.deletedAt), eq(tasks.followsOwner, true))),
  ]);
  return { id, message: fx.message };
}

/** Areas (cities read from addresses) in this workspace with how many businesses each has, A to Z. */
export async function listAreas(ctx: Ctx) {
  return db()
    .select({ city: contacts.city, count: sql<number>`count(*)::int` })
    .from(contacts)
    .where(and(...baseConds(ctx), isNotNull(contacts.city)))
    .groupBy(contacts.city)
    .orderBy(asc(contacts.city));
}

