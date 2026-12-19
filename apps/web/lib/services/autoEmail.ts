import "server-only";
import { and, asc, eq, gte, inArray, isNull, lte, sql } from "drizzle-orm";
import { activities, cadenceSteps, contacts, googleConnections, messageTemplates, tasks, user, workspaces } from "@grove/db";
import { AUTO_EMAIL_DAILY_CAP, DEFAULT_EMAIL_FOOTER, FOOTER_ADDRESS_PLACEHOLDER, autoEmailEarliest, autoEmailEligible, onComplete, replyTaskTitle, todayIn, unknownFields } from "@grove/core";
import { z } from "zod";
import { db } from "../db";
import { decryptSecret, encryptSecret } from "../crypto";
import { accessToken, GoogleError, googleEnabled, revokeToken, sendGmail } from "../google";
import { canSeeAll, requireRole, type Ctx } from "./ctx";
import { applyEffects, toState } from "./effects";
import { fillTemplate, pickTemplate } from "./messages";
import { loadMembers, loadStages, loadSteps } from "./workspace";

/** What the Email sending page shows: the switch, your connection and, for managers, the team's. */
export async function getEmailSettings(ctx: Ctx) {
  const [ws] = await db().select({ autoEmail: workspaces.autoEmail, footer: workspaces.emailFooter }).from(workspaces).where(eq(workspaces.id, ctx.workspace.id));
  const members = await loadMembers(ctx.workspace.id);
  const conns = await db()
    .select({ userId: googleConnections.userId, email: googleConnections.email, lastError: googleConnections.lastError, canRead: googleConnections.canRead })
    .from(googleConnections)
    .where(inArray(googleConnections.userId, members.map((m) => m.id)));
  const mine = conns.find((c) => c.userId === ctx.userId) ?? null;
  const manager = ctx.role === "owner" || ctx.role === "manager";
  return {
    available: googleEnabled(),
    autoEmail: ws?.autoEmail ?? false,
    footer: ws?.footer ?? null,
    footerDraft: ws?.footer ?? DEFAULT_EMAIL_FOOTER,
    canToggle: manager,
    mine,
    team: manager ? members.map((m) => ({ id: m.id, name: m.name, connected: conns.find((c) => c.userId === m.id) ?? null })) : [],
  };
}

export async function setWorkspaceAutoEmail(ctx: Ctx, raw: unknown) {
  requireRole(ctx, ["owner", "manager"]);
  const { on } = z.object({ on: z.boolean() }).parse(raw);
  if (on && !googleEnabled()) throw new Error("Google sending is not set up on the server yet.");
  if (on && !ctx.workspace.emailFooter?.trim()) throw new Error("Save an email footer with your opt-out line and mailing address first. It is on the Email sending page.");
  await db().update(workspaces).set({ autoEmail: on }).where(eq(workspaces.id, ctx.workspace.id));
  return { message: on ? "Email follow-ups will now send automatically." : "Automatic emails are off. Email steps stay on Today as tasks." };
}

/** Per business off switch. Anyone who can see the business can change it. */
export async function setContactAutoEmail(ctx: Ctx, raw: unknown) {
  const { id, on } = z.object({ id: z.string().uuid(), on: z.boolean() }).parse(raw);
  const res = await db()
    .update(contacts)
    .set({ autoEmail: on })
    .where(and(eq(contacts.id, id), eq(contacts.workspaceId, ctx.workspace.id), isNull(contacts.deletedAt), canSeeAll(ctx) ? undefined : eq(contacts.ownerId, ctx.userId)))
    .returning({ id: contacts.id });
  if (!res.length) throw new Error("That business was not found.");
  return { message: on ? "Automatic emails on for this business." : "Automatic emails off for this business. Its email steps stay as tasks." };
}

export async function saveGoogleConnection(userId: string, email: string, refreshToken: string, canRead: boolean) {
  const sealed = encryptSecret(refreshToken);
  await db()
    .insert(googleConnections)
    .values({ userId, email, refreshToken: sealed, canRead })
    .onConflictDoUpdate({ target: googleConnections.userId, set: { email, refreshToken: sealed, canRead, lastError: null, updatedAt: new Date() } });
}

export async function disconnectGoogle(ctx: Ctx) {
  const [row] = await db().delete(googleConnections).where(eq(googleConnections.userId, ctx.userId)).returning();
  if (row) await revokeToken(decryptSecret(row.refreshToken)).catch(() => undefined);
  return { message: "Google disconnected. Your email steps will stay as tasks." };
}

export interface AutoEmailResult {
  workspaces: number;
  sent: number;
  skipped: number;
  failed: number;
}

/**
 * Daily job. For each workspace with automatic email on, sends email follow-up steps that are
 * due (up to 2 days overdue) from the business owner's Google account, then completes the
 * task the normal way so the next step is scheduled. Anything that cannot send stays a task.
 */
export async function runAutoEmails(now: Date): Promise<AutoEmailResult> {
  const out: AutoEmailResult = { workspaces: 0, sent: 0, skipped: 0, failed: 0 };
  if (!googleEnabled()) return out;
  const wss = await db().select().from(workspaces).where(and(eq(workspaces.autoEmail, true), isNull(workspaces.deletedAt)));
  for (const ws of wss) {
    out.workspaces++;
    const today = todayIn(ws.timezone, now);
    const rows = await db()
      .select({ task: tasks, contact: contacts, stepDay: cadenceSteps.day })
      .from(tasks)
      .innerJoin(contacts, eq(contacts.id, tasks.contactId))
      .leftJoin(cadenceSteps, eq(cadenceSteps.id, tasks.cadenceStepId))
      .where(
        and(
          eq(tasks.workspaceId, ws.id),
          eq(tasks.kind, "followup"),
          eq(tasks.channel, "email"),
          isNull(tasks.doneAt),
          isNull(tasks.deletedAt),
          isNull(tasks.autoSentAt),
          lte(tasks.dueDate, today),
          gte(tasks.dueDate, autoEmailEarliest(today)),
          isNull(contacts.deletedAt),
          eq(contacts.autoEmail, true),
        ),
      )
      .orderBy(asc(tasks.dueDate))
      .limit(1000);
    if (!rows.length) continue;

    const [stages, steps, templates, conns, people] = await Promise.all([
      loadStages(ws.id),
      loadSteps(ws.id),
      db().select().from(messageTemplates).where(and(eq(messageTemplates.workspaceId, ws.id), isNull(messageTemplates.deletedAt), eq(messageTemplates.channel, "email"))),
      db().select().from(googleConnections),
      db().select({ id: user.id, name: user.name }).from(user).where(inArray(user.id, [...new Set(rows.map((r) => r.contact.ownerId))])),
    ]);
    const tokens = new Map<string, string | null>();
    const sentBy = new Map<string, number>();

    for (const { task, contact, stepDay } of rows) {
      if (!autoEmailEligible(task, contact, today)) continue;
      const ownerId = contact.ownerId;
      const conn = conns.find((c) => c.userId === ownerId);
      if (!conn || conn.lastError || (sentBy.get(ownerId) ?? 0) >= AUTO_EMAIL_DAILY_CAP) {
        out.skipped++;
        continue;
      }
      const tpl = pickTemplate(templates, "email", stepDay ?? null);
      if (!tpl) {
        out.skipped++;
        continue;
      }
      // Claim the task first so a retry or an overlapping run can never send it twice.
      const claimed = await db()
        .update(tasks)
        .set({ autoSentAt: new Date() })
        .where(and(eq(tasks.id, task.id), isNull(tasks.autoSentAt), isNull(tasks.doneAt)))
        .returning({ id: tasks.id });
      if (!claimed.length) continue;

      const ownerName = people.find((p) => p.id === ownerId)?.name ?? ws.name;
      const filled = fillTemplate(tpl, { business: contact.name, contactName: contact.contactName, owner: ownerName, company: ws.name, footer: ws.emailFooter });
      const subject = filled.subject?.trim() || `Following up, ${contact.name}`;
      const ctx = { userId: ownerId, name: ownerName, email: conn.email, role: "owner", workspace: { id: ws.id, name: ws.name, timezone: ws.timezone, visibility: ws.visibility }, today, automated: true } as Ctx;

      try {
        if (!tokens.has(ownerId)) tokens.set(ownerId, await accessToken(decryptSecret(conn.refreshToken)));
        await sendGmail(tokens.get(ownerId)!, { fromName: ownerName, fromEmail: conn.email, to: contact.email!.trim(), subject, text: filled.body });
      } catch (e) {
        out.failed++;
        const reason = e instanceof GoogleError && e.needsReconnect ? "Google access was removed. Reconnect on the Email sending page." : "Google would not send it.";
        if (e instanceof GoogleError && e.needsReconnect) {
          conn.lastError = reason;
          await db().update(googleConnections).set({ lastError: reason }).where(eq(googleConnections.id, conn.id));
        }
        console.error("Auto email failed", task.id, e);
        await db().insert(activities).values({ workspaceId: ws.id, contactId: contact.id, actorId: null, origin: "automated", type: "system", body: `Automatic email did not send. ${reason} The task is still on Today to send by hand.` });
        continue;
      }

      sentBy.set(ownerId, (sentBy.get(ownerId) ?? 0) + 1);
      out.sent++;
      const fx = onComplete({ task: { id: task.id, kind: task.kind, cadenceStepId: task.cadenceStepId, dueDate: task.dueDate, stepDay }, contact: toState(contact), stages, steps, today });
      fx.activities.unshift({ type: "email", action: "email", body: `Sent automatically from ${conn.email}: ${subject}`, taskId: task.id });
      await applyEffects(ctx, contact.id, fx, [db().update(tasks).set({ doneAt: new Date() }).where(eq(tasks.id, task.id)) as never]);
    }
  }
  return out;
}

/** Counts shown on the cadence page: how many email steps will go out next run. */
export async function autoEmailQueueSize(ctx: Ctx) {
  const [r] = await db()
    .select({ n: sql<number>`count(*)::int` })
    .from(tasks)
    .innerJoin(contacts, eq(contacts.id, tasks.contactId))
    .where(
      and(
        eq(tasks.workspaceId, ctx.workspace.id),
        eq(tasks.kind, "followup"),
        eq(tasks.channel, "email"),
        isNull(tasks.doneAt),
        isNull(tasks.deletedAt),
        isNull(tasks.autoSentAt),
        lte(tasks.dueDate, ctx.today),
        gte(tasks.dueDate, autoEmailEarliest(ctx.today)),
        eq(contacts.autoEmail, true),
        isNull(contacts.deletedAt),
      ),
    );
  return r?.n ?? 0;
}

/** Whether the workspace switch is on, for the business page. Null when Google sending is not set up. */
export async function workspaceAutoEmail(ctx: Ctx): Promise<boolean | null> {
  if (!googleEnabled()) return null;
  const [ws] = await db().select({ on: workspaces.autoEmail }).from(workspaces).where(eq(workspaces.id, ctx.workspace.id));
  return ws?.on ?? false;
}

const footerInput = z.object({ footer: z.string().trim().min(20, "Add an opt-out line and your mailing address.").max(600, "Keep the footer under 600 characters.") });

/** The footer added under every follow-up email, automatic or opened from Today. */
export async function saveEmailFooter(ctx: Ctx, raw: unknown) {
  requireRole(ctx, ["owner", "manager"]);
  const { footer } = footerInput.parse(raw);
  if (footer.includes(FOOTER_ADDRESS_PLACEHOLDER)) throw new Error("Replace [your mailing address] with your real business address.");
  const bad = unknownFields(footer);
  if (bad.length) throw new Error(`Unknown field ${bad.map((b) => `{{${b}}}`).join(", ")}. Check the spelling.`);
  await db().update(workspaces).set({ emailFooter: footer }).where(eq(workspaces.id, ctx.workspace.id));
  return { message: "Footer saved. It is added to every follow-up email." };
}

const sendInput = z.object({
  id: z.string().uuid(),
  subject: z.string().trim().min(1, "Add a subject.").max(200, "Keep the subject under 200 characters."),
  body: z.string().trim().min(1, "Write a message first.").max(10_000, "Keep the message under 10,000 characters."),
});

/**
 * Sends one email to a business from the signed in person's own Google account. The workspace
 * footer is added under the message, the email is logged on the business, and any open
 * "Reply to" task for it is completed.
 */
export async function sendBusinessEmail(ctx: Ctx, raw: unknown) {
  if (!googleEnabled()) throw new Error("Google sending is not set up on the server yet.");
  const input = sendInput.parse(raw);
  const [c] = await db()
    .select()
    .from(contacts)
    .where(and(eq(contacts.id, input.id), eq(contacts.workspaceId, ctx.workspace.id), isNull(contacts.deletedAt), canSeeAll(ctx) ? undefined : eq(contacts.ownerId, ctx.userId)));
  if (!c) throw new Error("That business was not found.");
  const to = c.email?.trim();
  if (!to) throw new Error("Add an email address to this business first.");
  const [conn] = await db().select().from(googleConnections).where(eq(googleConnections.userId, ctx.userId));
  if (!conn) throw new Error("Connect your Google account first. It is on the Email sending page.");
  if (conn.lastError) throw new Error(conn.lastError);

  const filled = fillTemplate(
    { id: "", name: "", channel: "email", day: null, subject: null, body: input.body },
    { business: c.name, contactName: c.contactName, owner: ctx.name, company: ctx.workspace.name, footer: ctx.workspace.emailFooter },
  );
  try {
    const token = await accessToken(decryptSecret(conn.refreshToken));
    await sendGmail(token, { fromName: ctx.name, fromEmail: conn.email, to, subject: input.subject, text: filled.body });
  } catch (e) {
    if (e instanceof GoogleError && e.needsReconnect) {
      const reason = "Google access was removed. Reconnect on the Email sending page.";
      await db().update(googleConnections).set({ lastError: reason }).where(eq(googleConnections.id, conn.id));
      throw new Error(reason);
    }
    console.error("Manual email failed", c.id, e);
    throw new Error("Google would not send it. Try again in a moment.");
  }
  await db().insert(activities).values({ workspaceId: ctx.workspace.id, contactId: c.id, actorId: ctx.userId, origin: "human", action: "email", type: "email", body: `Sent from ${conn.email}: ${input.subject}` });
  await db()
    .update(tasks)
    .set({ doneAt: new Date(), completedBy: ctx.userId })
    .where(and(eq(tasks.workspaceId, ctx.workspace.id), eq(tasks.contactId, c.id), eq(tasks.kind, "manual"), eq(tasks.title, replyTaskTitle(c.name)), isNull(tasks.doneAt), isNull(tasks.deletedAt)));
  return { message: `Email sent to ${c.name}.` };
}

/** Turns automatic emails on or off for many businesses at once (the ones in the filtered list). */
export async function setAutoEmailForMany(ctx: Ctx, raw: unknown) {
  const { ids, on } = z.object({ ids: z.array(z.string().uuid()).min(1).max(500), on: z.boolean() }).parse(raw);
  const res = await db()
    .update(contacts)
    .set({ autoEmail: on })
    .where(and(inArray(contacts.id, ids), eq(contacts.workspaceId, ctx.workspace.id), isNull(contacts.deletedAt), canSeeAll(ctx) ? undefined : eq(contacts.ownerId, ctx.userId)))
    .returning({ id: contacts.id });
  const n = res.length;
  return { message: `Automatic emails ${on ? "on" : "off"} for ${n} ${n === 1 ? "business" : "businesses"}.` };
}

/** Email templates filled in for one business, for the Send email window. */
export async function emailOptionsFor(ctx: Ctx, c: { name: string; contactName: string | null }, templates: import("./messages").MessageTemplateView[]) {
  return templates
    .filter((t) => t.channel === "email")
    .map((t) => {
      const f = fillTemplate(t, { business: c.name, contactName: c.contactName, owner: ctx.name, company: ctx.workspace.name, footer: null });
      return { id: t.id, name: t.name, subject: f.subject ?? "", body: f.body };
    });
}

/** Whether the signed in person can send from Grove right now. */
export async function canSendEmail(ctx: Ctx): Promise<boolean> {
  if (!googleEnabled()) return false;
  const [c] = await db().select({ lastError: googleConnections.lastError }).from(googleConnections).where(eq(googleConnections.userId, ctx.userId));
  return Boolean(c && !c.lastError);
}
