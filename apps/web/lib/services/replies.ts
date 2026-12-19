import "server-only";
import { and, desc, eq, inArray, isNotNull, isNull, sql } from "drizzle-orm";
import { activities, contacts, googleConnections, inboundEmails, memberships, tasks, user, workspaces } from "@grove/db";
import { chunk, emailAddressOf, onReplied, replySearchQuery, replyTaskTitle, stripQuoted, todayIn } from "@grove/core";
import { db } from "../db";
import { decryptSecret } from "../crypto";
import { accessToken, GoogleError, googleEnabled, readMessage, searchMessages } from "../google";
import { canSeeAll, type Ctx } from "./ctx";
import { applyEffects, openTasksFor, toState } from "./effects";
import { loadStages, loadSteps } from "./workspace";

/** On page loads, an inbox is checked at most this often. */
const RECHECK_MS = 10 * 60 * 1000;
/** First check, or after a long gap, looks back this far. */
const FIRST_LOOKBACK_MS = 3 * 24 * 60 * 60 * 1000;
const MAX_BODY = 20_000;

export interface ReplyCheckResult {
  inboxes: number;
  found: number;
  stopped: number;
}

/**
 * Looks in each connected inbox for mail from any business's email address. Each new email is
 * saved on the business and logged; if the business was in an active follow-up cadence, the
 * cadence stops and it moves to the stage marked for replies, exactly like pressing They replied.
 */
export async function checkReplies(now: Date, onlyUserId?: string, force = false): Promise<ReplyCheckResult> {
  const out: ReplyCheckResult = { inboxes: 0, found: 0, stopped: 0 };
  if (!googleEnabled()) return out;
  const conns = await db()
    .select()
    .from(googleConnections)
    .where(and(eq(googleConnections.canRead, true), isNull(googleConnections.lastError), onlyUserId ? eq(googleConnections.userId, onlyUserId) : undefined));

  for (const conn of conns) {
    if (!force && conn.repliesCheckedAt && now.getTime() - conn.repliesCheckedAt.getTime() < RECHECK_MS) continue;
    // Claim this check so two page loads at once do not both run it.
    const claimed = await db()
      .update(googleConnections)
      .set({ repliesCheckedAt: now })
      .where(and(eq(googleConnections.id, conn.id), conn.repliesCheckedAt ? eq(googleConnections.repliesCheckedAt, conn.repliesCheckedAt) : isNull(googleConnections.repliesCheckedAt)))
      .returning({ id: googleConnections.id });
    if (!claimed.length) continue;
    out.inboxes++;
    // Overlap the last check by an hour; already saved emails are skipped by their Gmail id.
    const since = new Date(Math.max(now.getTime() - FIRST_LOOKBACK_MS, (conn.repliesCheckedAt?.getTime() ?? 0) - 60 * 60 * 1000));

    const wsIds = (await db().select({ id: memberships.workspaceId }).from(memberships).where(and(eq(memberships.userId, conn.userId), isNull(memberships.deletedAt)))).map((r) => r.id);
    if (!wsIds.length) continue;
    const people = await db()
      .select({ id: contacts.id, email: contacts.email, workspaceId: contacts.workspaceId })
      .from(contacts)
      .where(and(inArray(contacts.workspaceId, wsIds), isNull(contacts.deletedAt), isNotNull(contacts.email), sql`trim(${contacts.email}) <> ''`));
    const byAddress = new Map<string, typeof people>();
    for (const p of people) {
      const a = p.email!.trim().toLowerCase();
      if (a === conn.email) continue;
      byAddress.set(a, [...(byAddress.get(a) ?? []), p]);
    }
    if (!byAddress.size) continue;

    let token: string;
    try {
      token = await accessToken(decryptSecret(conn.refreshToken));
    } catch (e) {
      if (e instanceof GoogleError && e.needsReconnect) {
        await db().update(googleConnections).set({ lastError: "Google access was removed. Reconnect on the Email sending page." }).where(eq(googleConnections.id, conn.id));
      }
      console.error("Reply check: token failed", conn.userId, e);
      continue;
    }

    const ids = new Set<string>();
    for (const group of chunk([...byAddress.keys()], 25)) {
      try {
        for (const id of await searchMessages(token, replySearchQuery(group, since))) ids.add(id);
      } catch (e) {
        console.error("Reply check: search failed", conn.userId, e);
      }
    }
    if (!ids.size) continue;
    const known = new Set(
      (await db().select({ g: inboundEmails.gmailId }).from(inboundEmails).where(and(eq(inboundEmails.userId, conn.userId), inArray(inboundEmails.gmailId, [...ids])))).map((r) => r.g),
    );

    for (const id of ids) {
      if (known.has(id)) continue;
      let msg: Awaited<ReturnType<typeof readMessage>>;
      try {
        msg = await readMessage(token, id);
      } catch (e) {
        console.error("Reply check: read failed", id, e);
        continue;
      }
      const from = emailAddressOf(msg.from);
      const matches = from ? byAddress.get(from) : undefined;
      if (!from || !matches) continue;
      const body = stripQuoted(msg.text).slice(0, MAX_BODY);
      for (const m of matches) {
        const saved = await db()
          .insert(inboundEmails)
          .values({ workspaceId: m.workspaceId, contactId: m.id, userId: conn.userId, gmailId: msg.id, threadId: msg.threadId, fromEmail: from, subject: msg.subject, body, receivedAt: msg.receivedAt })
          .onConflictDoNothing()
          .returning({ id: inboundEmails.id });
        if (!saved.length) continue;
        out.found++;
        if (await stopCadenceForReply(m.workspaceId, m.id, conn.userId, msg.subject, now)) out.stopped++;
      }
    }
  }
  return out;
}

/**
 * Logs the email, makes sure the owner has a "Reply to" task for it (leads, clients and anyone
 * else), and for a lead in an active cadence runs the same steps as They replied.
 */
async function stopCadenceForReply(workspaceId: string, contactId: string, inboxUserId: string, subject: string | null, now: Date) {
  const [ws] = await db().select().from(workspaces).where(eq(workspaces.id, workspaceId));
  const [row] = await db().select().from(contacts).where(eq(contacts.id, contactId));
  if (!ws || !row) return false;
  const label = `Email reply${subject ? `: ${subject}` : ""}`;
  const today = todayIn(ws.timezone, now);
  let stopped = false;
  if (!row.cadenceActive) {
    // The lead did this, not the teammate whose inbox it reached, so there is no actor.
    await db().insert(activities).values({ workspaceId, contactId, actorId: null, origin: "automated", action: "reply.received", type: "reply", body: label });
  } else {
    const [owner] = await db().select({ name: user.name, email: user.email }).from(user).where(eq(user.id, row.ownerId));
    const ctx = { userId: row.ownerId, name: owner?.name ?? "", email: owner?.email ?? "", role: "owner", workspace: { id: ws.id, name: ws.name, timezone: ws.timezone, visibility: ws.visibility, emailFooter: ws.emailFooter }, today, automated: true } as Ctx;
    const [stages, steps, open] = await Promise.all([
      loadStages(workspaceId),
      loadSteps(workspaceId),
      openTasksFor(ctx, contactId),
    ]);
    const fx = onReplied({ contact: toState(row), stages, openTasks: open, steps, today });
    fx.activities = fx.activities.map((a) => (a.type === "reply" ? { ...a, body: `${label}. Follow-ups stopped.` } : a));
    await applyEffects(ctx, contactId, fx);
    stopped = true;
  }
  await ensureReplyTask(workspaceId, row, subject, today);
  return stopped;
}

/** One open "Reply to" task per business, due today and owned by the business owner. */
async function ensureReplyTask(workspaceId: string, row: { id: string; name: string; ownerId: string }, subject: string | null, today: string) {
  const title = replyTaskTitle(row.name);
  const [open] = await db()
    .select({ id: tasks.id })
    .from(tasks)
    .where(and(eq(tasks.contactId, row.id), eq(tasks.kind, "manual"), eq(tasks.title, title), isNull(tasks.doneAt), isNull(tasks.deletedAt)))
    .limit(1);
  if (open) return;
  await db().insert(tasks).values({ workspaceId, contactId: row.id, kind: "manual", channel: "email", title, note: subject ? `They emailed: ${subject}` : "They emailed.", dueDate: today, ownerId: row.ownerId });
}

/** Runs the check for this person in the background when their inbox has not been checked lately. */
export async function maybeCheckMyReplies(ctx: Ctx) {
  try {
    await checkReplies(new Date(), ctx.userId);
  } catch (e) {
    console.error("Reply check failed", e);
  }
}

/** Emails from this business, newest first. Marks them seen. */
export async function listRepliesFor(ctx: Ctx, contactId: string) {
  const rows = await db()
    .select({ id: inboundEmails.id, fromEmail: inboundEmails.fromEmail, subject: inboundEmails.subject, body: inboundEmails.body, receivedAt: inboundEmails.receivedAt, seenAt: inboundEmails.seenAt })
    .from(inboundEmails)
    .innerJoin(contacts, eq(contacts.id, inboundEmails.contactId))
    .where(and(eq(inboundEmails.workspaceId, ctx.workspace.id), eq(inboundEmails.contactId, contactId), isNull(inboundEmails.deletedAt), canSeeAll(ctx) ? undefined : eq(contacts.ownerId, ctx.userId)))
    .orderBy(desc(inboundEmails.receivedAt))
    .limit(20);
  const unseen = rows.filter((r) => !r.seenAt).map((r) => r.id);
  if (unseen.length) await db().update(inboundEmails).set({ seenAt: new Date() }).where(inArray(inboundEmails.id, unseen));
  return rows;
}

/** New replies not opened yet, for Today. Salespeople see replies on their own businesses. */
export async function listNewReplies(ctx: Ctx, mine: boolean) {
  return db()
    .select({ id: inboundEmails.id, contactId: contacts.id, business: contacts.name, subject: inboundEmails.subject, body: inboundEmails.body, receivedAt: inboundEmails.receivedAt })
    .from(inboundEmails)
    .innerJoin(contacts, eq(contacts.id, inboundEmails.contactId))
    .where(
      and(
        eq(inboundEmails.workspaceId, ctx.workspace.id),
        isNull(inboundEmails.seenAt),
        isNull(inboundEmails.deletedAt),
        isNull(contacts.deletedAt),
        mine || !canSeeAll(ctx) ? eq(contacts.ownerId, ctx.userId) : undefined,
      ),
    )
    .orderBy(desc(inboundEmails.receivedAt))
    .limit(20);
}

/** Who still needs to reconnect Google so replies can be read. */
export async function needsReadReconnect(ctx: Ctx) {
  const [c] = await db().select({ canRead: googleConnections.canRead }).from(googleConnections).where(eq(googleConnections.userId, ctx.userId));
  return Boolean(c && !c.canRead);
}


/** "Check for replies now" on the Email sending page. */
export async function checkMyRepliesNow(ctx: Ctx) {
  const r = await checkReplies(new Date(), ctx.userId, true);
  if (!r.inboxes) return { message: "Connect Google with reading allowed to check replies." };
  return { message: r.found ? `Found ${r.found} new ${r.found === 1 ? "reply" : "replies"}${r.stopped ? `, ${r.stopped} follow-up ${r.stopped === 1 ? "plan" : "plans"} stopped` : ""}.` : "No new replies." };
}
