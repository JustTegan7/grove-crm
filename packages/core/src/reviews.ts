import { z } from "zod";
import { addDays, maxYmd } from "./dates";
import { weekOf, type DayRange } from "./performance";

/**
 * Weekly meeting reviews. A review covers one Monday to Sunday week. Commitments made in it are for the week
 * after, and each one becomes an assigned task.
 */

const ymd = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Use YYYY-MM-DD");

/** Any day picks its week. */
export const startReviewInput = z.object({ day: ymd });

export const saveReviewInput = z.object({
  id: z.string().uuid(),
  notes: z.string().max(20000).optional(),
  blockers: z.string().max(20000).optional(),
  memberNotes: z.record(z.string().min(1).max(100), z.string().max(5000)).optional(),
});

export const addCommitmentInput = z.object({
  reviewId: z.string().uuid(),
  userId: z.string().min(1).max(100),
  text: z.string().trim().min(1, "Say what they will do.").max(300),
  dueDate: ymd,
});

/** The week after the review week, when commitments are due. */
export function commitmentWeek(review: DayRange): DayRange {
  return weekOf(addDays(review.to, 1));
}

/** Friday of the week after the review, or today if that has already passed. */
export function defaultCommitmentDue(review: DayRange, today: string): string {
  return maxYmd(addDays(commitmentWeek(review).from, 4), today);
}

export type CommitmentStatus = "done" | "open" | "overdue" | "removed";

/** How a commitment went, from its task. A task deleted by hand reads as removed. */
export function commitmentStatus(task: { doneAt: Date | string | null; deletedAt: Date | string | null; dueDate: string } | null, today: string): CommitmentStatus {
  if (!task || task.deletedAt) return "removed";
  if (task.doneAt) return "done";
  return task.dueDate < today ? "overdue" : "open";
}

/** Notes per teammate, trimmed, with blanks dropped and only current members kept. */
export function cleanMemberNotes(notes: Record<string, string>, memberIds: string[]): Record<string, string> {
  const out: Record<string, string> = {};
  for (const id of memberIds) {
    const v = notes[id]?.trim();
    if (v) out[id] = v;
  }
  return out;
}
