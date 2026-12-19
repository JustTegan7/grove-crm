import { z } from "zod";
import { addDays } from "./dates";

/**
 * Activity tracking. Every meaningful action is a row in `activities` with an action key,
 * who did it, and whether a person or Grove itself did it. Rows written before tracking
 * began have no action or origin, and reports show them as "before tracking" instead of
 * guessing who did them.
 */

export const ACTIVITY_ACTIONS = [
  "lead.created",
  "lead.imported",
  "lead.claimed",
  "lead.assigned",
  "call",
  "text",
  "email",
  "visit",
  "meeting",
  "note",
  "reply.received",
  "task.created",
  "task.reassigned",
  "task.completed",
  "stage.changed",
  "demo.requested",
  "demo.completed",
  "client.onboarded",
  "site.launched",
  "other",
] as const;
export type ActivityAction = (typeof ACTIVITY_ACTIONS)[number];

export const ACTIVITY_ORIGINS = ["human", "automated"] as const;
export type ActivityOrigin = (typeof ACTIVITY_ORIGINS)[number];

export const ACTION_LABELS: Record<ActivityAction, string> = {
  "lead.created": "Leads added",
  "lead.imported": "Leads imported",
  "lead.claimed": "Leads claimed",
  "lead.assigned": "Leads assigned",
  call: "Calls",
  text: "Texts",
  email: "Emails",
  visit: "Visits",
  meeting: "Meetings",
  note: "Notes",
  "reply.received": "Replies received",
  "task.created": "Tasks created",
  "task.reassigned": "Tasks reassigned",
  "task.completed": "Tasks completed",
  "stage.changed": "Pipeline moves",
  "demo.requested": "Demo requests",
  "demo.completed": "Demos completed",
  "client.onboarded": "Clients onboarded",
  "site.launched": "Websites launched",
  other: "Other",
};

/** Things a person can log by hand, including work done outside Grove. */
export const LOGGABLE_ACTIONS = ["call", "text", "email", "visit", "meeting", "note", "demo.completed", "client.onboarded", "site.launched", "other"] as const;
export type LoggableAction = (typeof LOGGABLE_ACTIONS)[number];

/**
 * Actions that are something the other side did, so they never count as anyone's work. A website demo request is
 * automated, so it is already left out; a teammate pressing Request demo is their work.
 */
const NOT_PERSONAL: ReadonlySet<ActivityAction> = new Set(["reply.received"]);

export interface TrackedEvent {
  action: string | null;
  origin: string | null;
  actorId: string | null;
}

/**
 * True when the event is something a teammate did: a person did it, Grove knows who, and it
 * is not the other side's action. Automatic emails, website demo requests, replies and rows
 * from before tracking never count.
 */
export function countsAsPersonal(e: TrackedEvent): boolean {
  if (e.origin !== "human" || !e.actorId || !e.action) return false;
  if (!(ACTIVITY_ACTIONS as readonly string[]).includes(e.action)) return false;
  return !NOT_PERSONAL.has(e.action as ActivityAction);
}

/** "human", "automated", or "untracked" for rows written before tracking began. */
export function originOf(e: Pick<TrackedEvent, "origin">): ActivityOrigin | "untracked" {
  return e.origin === "human" || e.origin === "automated" ? e.origin : "untracked";
}

/** The timeline pill keeps the existing activity types, so older phone apps still understand every row. */
export function timelineType(action: LoggableAction): "call" | "text" | "email" | "note" {
  return action === "call" || action === "text" || action === "email" ? action : "note";
}

/** The old log form sends only a type. Map it to an action so old phone apps keep working. */
export function actionForType(type: "call" | "text" | "email" | "note"): LoggableAction {
  return type;
}

// Dedupe keys. Unique per workspace while the row is live, so a retry, a double tap or two
// devices at once record the event once. An undo soft deletes the row, which frees the key.
export const dedupeKeys = {
  taskCompleted: (taskId: string) => `task.completed:${taskId}`,
  manualLog: (userId: string, clientId: string) => `log:${userId}:${clientId}`,
  siteLaunched: (contactId: string) => `site.launched:${contactId}`,
};

/** How far back a person can log something they did outside Grove. */
export const LOG_BACKDATE_DAYS = 30;

const ymd = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Use YYYY-MM-DD");

/**
 * Log an activity. Backward compatible: the old form and the phone app send `contactId`, `type`
 * and `body`. New fields are optional: `action` (defaults from type), `occurredOn` for work done
 * on an earlier day, and `clientId` so a retried request is recorded once. With no `contactId`
 * it is an activity outside Grove that is not about one business.
 */
export const logActivityInput = z
  .object({
    contactId: z.string().uuid().optional(),
    type: z.enum(["call", "text", "email", "note"]).optional(),
    action: z.enum(LOGGABLE_ACTIONS).optional(),
    body: z.string().trim().min(1).max(5000),
    occurredOn: ymd.optional(),
    clientId: z.string().uuid().optional(),
  })
  .refine((v) => v.type || v.action, { message: "Pick what you did." })
  .transform((v) => {
    const action: LoggableAction = v.action ?? actionForType(v.type!);
    return { contactId: v.contactId, action, type: v.type ?? timelineType(action), body: v.body, occurredOn: v.occurredOn, clientId: v.clientId };
  });
export type LogActivityInput = z.output<typeof logActivityInput>;

/** A backdated day must be today or within the last LOG_BACKDATE_DAYS days. Returns an error or null. */
export function checkOccurredOn(occurredOn: string | undefined, today: string): string | null {
  if (!occurredOn) return null;
  if (occurredOn > today) return "That day has not happened yet.";
  if (occurredOn < addDays(today, -LOG_BACKDATE_DAYS)) return `Log things from the last ${LOG_BACKDATE_DAYS} days.`;
  return null;
}
