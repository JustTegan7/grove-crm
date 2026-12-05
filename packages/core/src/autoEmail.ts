// Rules for sending email follow-up steps automatically. Pure.
import { addDays, type Ymd } from "./dates";

/** Reminders more than this many days overdue stay manual, so switching on never sends a backlog. */
export const AUTO_EMAIL_GRACE_DAYS = 2;
/** Most automatic emails sent from one person's account in one daily run. */
export const AUTO_EMAIL_DAILY_CAP = 100;

export function autoEmailEarliest(today: Ymd): Ymd {
  return addDays(today, -AUTO_EMAIL_GRACE_DAYS);
}

export function autoEmailEligible(
  task: { kind: string; channel: string | null; dueDate: Ymd; doneAt?: unknown; autoSentAt?: unknown },
  contact: { email: string | null; autoEmail: boolean; cadenceActive: boolean },
  today: Ymd,
): boolean {
  return (
    task.kind === "followup" &&
    task.channel === "email" &&
    !task.doneAt &&
    !task.autoSentAt &&
    task.dueDate <= today &&
    task.dueDate >= autoEmailEarliest(today) &&
    contact.autoEmail &&
    contact.cadenceActive &&
    Boolean(contact.email?.trim())
  );
}
