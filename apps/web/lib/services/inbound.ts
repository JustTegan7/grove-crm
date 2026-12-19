import "server-only";
import { and, desc, eq, gte, isNull, or, sql } from "drizzle-orm";
import { uuidv7 } from "uuidv7";
import { contacts, inboundLeads, memberships, tasks, user, workspaces } from "@grove/db";
import {
  addDays,
  cleanAttribution,
  contactedStage,
  idempotencyKey,
  inboundBusinessName,
  INBOUND_DEDUPE_DAYS,
  inboundLeadInput,
  inboundNote,
  inboundTask,
  normalizePhone,
  onCreate,
  todayIn,
  type Effects,
  type InboundLead,
} from "@grove/core";
import { db } from "../db";
import type { Ctx } from "./ctx";
import { applyEffects, toState } from "./effects";
import { loadStages, loadSteps } from "./workspace";

/** The website sent the same Idempotency-Key while the first request is still being handled. */
export class InboundInProgressError extends Error {}
/** Grove is missing the workspace, owner or contacted stage needed to take leads. */
export class InboundSetupError extends Error {}

export const DEFAULT_INBOUND_OWNER = "tegan@evergreendigitalco.com";

/**
 * Website leads have no signed-in member. They go to the workspace in GROVE_INBOUND_WORKSPACE_ID (required, so a
 * second workspace never catches them) and act as GROVE_INBOUND_OWNER_EMAIL, who is also the placeholder owner
 * of a lead until someone claims it.
 */
export async function inboundCtx(now: Date): Promise<Ctx> {
  const wsId = process.env.GROVE_INBOUND_WORKSPACE_ID?.trim();
  if (!wsId || !/^[0-9a-f-]{36}$/i.test(wsId)) throw new InboundSetupError("Inbound leads: GROVE_INBOUND_WORKSPACE_ID is not set.");
  const [ws] = await db()
    .select()
    .from(workspaces)
    .where(and(eq(workspaces.id, wsId), isNull(workspaces.deletedAt)))
    .limit(1);
  if (!ws) throw new InboundSetupError("Inbound leads: workspace not found.");

  const ownerEmail = (process.env.GROVE_INBOUND_OWNER_EMAIL || DEFAULT_INBOUND_OWNER).trim().toLowerCase();
  const [m] = await db()
    .select({ userId: user.id, name: user.name, email: user.email, tz: user.timezone, role: memberships.role })
    .from(memberships)
    .innerJoin(user, eq(user.id, memberships.userId))
    .where(and(eq(memberships.workspaceId, ws.id), isNull(memberships.deletedAt), sql`lower(${user.email}) = ${ownerEmail}`))
    .limit(1);
  if (!m) throw new InboundSetupError("Inbound leads: owner is not a member of the workspace.");

  return {
    userId: m.userId,
    name: m.name,
    email: m.email,
    role: m.role,
    workspace: { id: ws.id, name: ws.name, timezone: ws.timezone, visibility: ws.visibility === "own" ? "own" : "team", emailFooter: ws.emailFooter },
    today: todayIn(m.tz ?? ws.timezone, now),
    // A website form did this, so it never counts as the placeholder owner's work.
    automated: true,
  };
}

const noEffects = (): Effects => ({ createTasks: [], cancelTaskIds: [], contactPatch: {}, activities: [], message: "" });

/** A business with the same email or phone that was added, or asked for a demo, in the last 30 days. */
async function findRecentMatch(ctx: Ctx, lead: InboundLead, now: Date) {
  const since = new Date(now.getTime() - INBOUND_DEDUPE_DAYS * 86_400_000);
  const phone = normalizePhone(lead.phone);
  const same = [];
  if (lead.email) same.push(sql`lower(${contacts.email}) = ${lead.email}`);
  if (phone.length >= 7) same.push(sql`right(regexp_replace(coalesce(${contacts.phone}, ''), '\D', '', 'g'), 10) = right(${phone}, 10)`);
  if (!same.length) return null;
  const recentInbound = sql`exists (select 1 from ${inboundLeads} where ${inboundLeads.contactId} = ${contacts.id} and ${inboundLeads.createdAt} >= ${since})`;
  const [row] = await db()
    .select({ id: contacts.id, ownerId: contacts.ownerId, unclaimed: contacts.unclaimed })
    .from(contacts)
    .where(and(eq(contacts.workspaceId, ctx.workspace.id), isNull(contacts.deletedAt), or(...same), or(gte(contacts.createdAt, since), recentInbound)))
    .orderBy(desc(contacts.createdAt))
    .limit(1);
  return row ?? null;
}

export interface InboundResult {
  contactId: string;
  /** False when it matched a recent business, or when this Idempotency-Key was already handled. */
  created: boolean;
  repeat: boolean;
  replayed: boolean;
}

/**
 * One demo request from the website. A new business lands unclaimed in the contacted stage (looked up by stage
 * fields) with automatic emails off and no cadence. A repeat within 30 days logs a note on the existing business.
 * The Idempotency-Key is claimed first so a retried request never creates a second business.
 */
export async function createInboundLead(ctx: Ctx, raw: unknown, key: unknown, now = new Date()): Promise<InboundResult> {
  const lead = inboundLeadInput.parse(raw);
  const k = idempotencyKey.parse(key);
  const attr = cleanAttribution(lead);

  const [claim] = await db()
    .insert(inboundLeads)
    .values({
      id: uuidv7(),
      workspaceId: ctx.workspace.id,
      idempotencyKey: k,
      email: lead.email,
      phone: lead.phone,
      utmSource: attr.utm_source ?? null,
      utmMedium: attr.utm_medium ?? null,
      utmCampaign: attr.utm_campaign ?? null,
      utmTerm: attr.utm_term ?? null,
      utmContent: attr.utm_content ?? null,
      gclid: attr.gclid ?? null,
      gbraid: attr.gbraid ?? null,
      wbraid: attr.wbraid ?? null,
      landingPage: attr.landing_page ?? null,
      formPlacement: attr.form_placement ?? null,
    })
    .onConflictDoNothing()
    .returning({ id: inboundLeads.id });

  if (!claim) {
    const [prior] = await db()
      .select({ contactId: inboundLeads.contactId, repeat: inboundLeads.repeat })
      .from(inboundLeads)
      .where(and(eq(inboundLeads.workspaceId, ctx.workspace.id), eq(inboundLeads.idempotencyKey, k)))
      .limit(1);
    if (!prior?.contactId) throw new InboundInProgressError("This request is still being handled.");
    return { contactId: prior.contactId, created: false, repeat: prior.repeat, replayed: true };
  }

  try {
    const match = await findRecentMatch(ctx, lead, now);
    if (match) {
      const fx = noEffects();
      fx.activities.push({ type: "note", action: "demo.requested", body: inboundNote(lead, true) });
      // Still unclaimed: it is already waiting in the unclaimed list, so only the note is added.
      const [open] = match.unclaimed
        ? [{ id: "unclaimed" }]
        : await db()
        .select({ id: tasks.id })
        .from(tasks)
        .where(and(eq(tasks.workspaceId, ctx.workspace.id), eq(tasks.contactId, match.id), isNull(tasks.doneAt), isNull(tasks.deletedAt), gte(tasks.dueDate, addDays(ctx.today, -INBOUND_DEDUPE_DAYS))))
        .limit(1);
      if (!open) fx.createTasks.push(inboundTask(lead, match.ownerId, ctx.today, true));
      await applyEffects(ctx, match.id, fx, [db().update(inboundLeads).set({ contactId: match.id, repeat: true }).where(eq(inboundLeads.id, claim.id))]);
      return { contactId: match.id, created: false, repeat: true, replayed: false };
    }

    const [stages, steps] = await Promise.all([loadStages(ctx.workspace.id), loadSteps(ctx.workspace.id)]);
    const stage = contactedStage(stages);
    if (!stage) throw new InboundSetupError("Inbound leads: no active stage that stops the cadence.");

    const [row] = await db()
      .insert(contacts)
      .values({
        workspaceId: ctx.workspace.id,
        name: inboundBusinessName(lead),
        niche: lead.niche,
        source: attr.utm_source ? `Website demo request (${attr.utm_source})` : "Website demo request",
        contactName: lead.name,
        phone: lead.phone,
        email: lead.email,
        website: lead.website,
        stageId: stage.id,
        ownerId: ctx.userId,
        autoEmail: false,
        unclaimed: true,
        createdBy: ctx.userId,
      })
      .returning();

    // A stop stage never starts a cadence, so no follow-up emails are scheduled.
    const fx = onCreate(toState(row), stage, steps, ctx.today);
    fx.contactPatch = { ...fx.contactPatch, cadenceActive: false };
    fx.activities.unshift({ type: "system", action: "demo.requested", body: `Added to ${stage.label} from a website demo request` });
    fx.activities.push({ type: "note", body: inboundNote(lead, false) });
    // No task yet: the lead waits in Unclaimed leads on Today, and whoever claims it gets the task.
    await applyEffects(ctx, row.id, fx, [db().update(inboundLeads).set({ contactId: row.id }).where(eq(inboundLeads.id, claim.id))]);
    return { contactId: row.id, created: true, repeat: false, replayed: false };
  } catch (e) {
    // Free the key so the website can retry.
    await db().delete(inboundLeads).where(eq(inboundLeads.id, claim.id));
    throw e;
  }
}
