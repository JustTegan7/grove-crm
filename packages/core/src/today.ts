/**
 * Today's work, in the order it should be done. Each open task lands in exactly one group:
 * blocked work is pulled out so it never hides what can be done now, and build work and meeting
 * commitments due later this week are lifted out of "coming up" so they are not missed.
 */
export const TODAY_GROUPS = ["overdue", "today", "build", "blocked", "commitments", "later"] as const;
export type TodayGroup = (typeof TODAY_GROUPS)[number];

export type TodayTask = {
  dueDate: string;
  blockedReason?: string | null;
  /** A fulfillment workflow step, such as a demo or a build. */
  workflow?: boolean;
  /** A task created from a meeting commitment. */
  commitment?: boolean;
};

export function todayGroupFor(t: TodayTask, today: string): TodayGroup {
  if (t.blockedReason) return "blocked";
  if (t.dueDate < today) return "overdue";
  if (t.dueDate === today) return "today";
  if (t.workflow) return "build";
  if (t.commitment) return "commitments";
  return "later";
}

/** Groups tasks for Today, keeping each group's incoming order (already sorted by due date). */
export function planToday<T extends TodayTask>(tasks: T[], today: string): Record<TodayGroup, T[]> {
  const out = Object.fromEntries(TODAY_GROUPS.map((g) => [g, [] as T[]])) as Record<TodayGroup, T[]>;
  for (const t of tasks) out[todayGroupFor(t, today)].push(t);
  return out;
}
