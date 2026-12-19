import { z } from "zod";
import { ACTION_LABELS, ACTIVITY_ACTIONS, countsAsPersonal, originOf, type ActivityAction } from "./activity";
import { addDays, diffDays } from "./dates";

/**
 * Team performance. Weeks run Monday to Sunday in the workspace time zone. Every number is
 * worked out here from plain rows, so the rules are tested without a database.
 */

const ymd = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);

export interface DayRange {
  from: string;
  to: string;
}

/** 0 = Monday ... 6 = Sunday, for a YYYY-MM-DD day. Pure: noon UTC never crosses a date line. */
export function weekdayIndex(day: string): number {
  return (new Date(`${day}T12:00:00Z`).getUTCDay() + 6) % 7;
}

/** The Monday to Sunday week holding `day`. */
export function weekOf(day: string): DayRange {
  const from = addDays(day, -weekdayIndex(day));
  return { from, to: addDays(from, 6) };
}

export const rangeDays = (r: DayRange) => diffDays(r.to, r.from) + 1;

/** The same number of days right before `r`. For a week, that is the previous week. */
export function previousRange(r: DayRange): DayRange {
  const n = rangeDays(r);
  return { from: addDays(r.from, -n), to: addDays(r.from, -1) };
}

export const isFullWeek = (r: DayRange) => weekdayIndex(r.from) === 0 && rangeDays(r) === 7;

export const MAX_RANGE_DAYS = 92;

export const performanceInput = z.object({
  from: ymd.optional(),
  to: ymd.optional(),
  userId: z.string().min(1).max(100).optional(),
});

/** No dates means this week. One date means its week. Two dates are a custom range, up to 92 days. */
export function resolveRange(input: { from?: string; to?: string }, today: string): DayRange {
  if (!input.from && !input.to) return weekOf(today);
  if (!input.from || !input.to) return weekOf((input.from ?? input.to)!);
  const r = input.from <= input.to ? { from: input.from, to: input.to } : { from: input.to, to: input.from };
  if (rangeDays(r) > MAX_RANGE_DAYS) throw new Error(`Pick ${MAX_RANGE_DAYS} days or fewer.`);
  return r;
}

// ---------- goals ----------

/** What a weekly goal can count. "activities" is everything a person did that counts as theirs. */
export const GOAL_METRICS = ["activities", "tasks.completed", "call", "text", "email", "visit", "meeting", "lead.created", "lead.claimed", "demo.completed", "client.onboarded", "site.launched", "stage.changed"] as const;
export type GoalMetric = (typeof GOAL_METRICS)[number];

export const GOAL_LABELS: Record<GoalMetric, string> = {
  activities: "Activities",
  "tasks.completed": "Tasks completed",
  call: ACTION_LABELS.call,
  text: ACTION_LABELS.text,
  email: ACTION_LABELS.email,
  visit: ACTION_LABELS.visit,
  meeting: ACTION_LABELS.meeting,
  "lead.created": ACTION_LABELS["lead.created"],
  "lead.claimed": ACTION_LABELS["lead.claimed"],
  "demo.completed": ACTION_LABELS["demo.completed"],
  "client.onboarded": ACTION_LABELS["client.onboarded"],
  "site.launched": ACTION_LABELS["site.launched"],
  "stage.changed": ACTION_LABELS["stage.changed"],
};

export const setGoalsInput = z.object({
  userId: z.string().min(1).max(100),
  goals: z
    .array(z.object({ metric: z.enum(GOAL_METRICS), target: z.coerce.number().int().min(0).max(10000) }))
    .max(GOAL_METRICS.length)
    .refine((g) => new Set(g.map((x) => x.metric)).size === g.length, { message: "Each goal once." }),
});

/** Weekly targets scale to the range, so a two week range doubles them. Rounded up so a goal never reads 0. */
export function scaledTarget(weekly: number, r: DayRange): number {
  if (weekly <= 0) return 0;
  return Math.max(1, Math.round((weekly * rangeDays(r)) / 7));
}

// ---------- the report ----------

/** Bookkeeping events. Shown in breakdowns but not counted as activities. Task completions are counted from tasks. */
const NOT_ACTIVITIES: ReadonlySet<string> = new Set(["task.created", "task.reassigned", "task.completed"]);

export interface PerfEvent {
  actorId: string | null;
  action: string | null;
  origin: string | null;
  day: string;
}
export interface PerfDoneTask {
  completedBy: string | null;
  /** Set when the automatic sender did it. */
  auto: boolean;
  day: string;
}
export interface PerfOpenTask {
  ownerId: string;
  dueDate: string;
}
export interface PerfGoal {
  userId: string;
  metric: string;
  target: number;
}
export interface PerfMember {
  id: string;
  name: string;
}

export interface Totals {
  activities: number;
  tasksCompleted: number;
  byAction: Partial<Record<ActivityAction, number>>;
}
export interface MemberReport extends Totals {
  id: string;
  name: string;
  open: number;
  overdue: number;
  previous: Totals;
  goals: { metric: GoalMetric; label: string; target: number; actual: number; met: boolean }[];
}
export interface TeamReport {
  range: DayRange;
  previousRange: DayRange;
  fullWeek: boolean;
  team: Totals & { open: number; overdue: number; previous: Totals; origin: { human: number; automated: number; untracked: number } };
  members: MemberReport[];
}

const inRange = (day: string, r: DayRange) => day >= r.from && day <= r.to;

function totalsFor(userId: string | null, events: PerfEvent[], done: PerfDoneTask[], r: DayRange): Totals {
  const byAction: Partial<Record<ActivityAction, number>> = {};
  let activities = 0;
  for (const e of events) {
    if (!inRange(e.day, r) || !countsAsPersonal(e)) continue;
    if (userId && e.actorId !== userId) continue;
    const a = e.action as ActivityAction;
    byAction[a] = (byAction[a] ?? 0) + 1;
    if (!NOT_ACTIVITIES.has(a)) activities++;
  }
  // Only tasks a person pressed Done on. Automatic and untracked completions are counted in the team origin split.
  const tasksCompleted = done.filter((t) => inRange(t.day, r) && t.completedBy && (!userId || t.completedBy === userId)).length;
  return { activities, tasksCompleted, byAction };
}

function metricValue(t: Totals, metric: GoalMetric): number {
  if (metric === "activities") return t.activities;
  if (metric === "tasks.completed") return t.tasksCompleted;
  return t.byAction[metric] ?? 0;
}

/**
 * Builds the report. `events` and `done` should cover both `range` and its previous range. Every member is listed,
 * including those with nothing recorded. Open and overdue are as of `today`, since past open counts are not kept.
 */
export function buildReport(args: {
  range: DayRange;
  today: string;
  members: PerfMember[];
  events: PerfEvent[];
  done: PerfDoneTask[];
  open: PerfOpenTask[];
  goals: PerfGoal[];
}): TeamReport {
  const { range, today, members, events, done, open, goals } = args;
  const prev = previousRange(range);
  const memberIds = new Set(members.map((m) => m.id));

  const rows: MemberReport[] = members.map((m) => {
    const now = totalsFor(m.id, events, done, range);
    const mine = open.filter((t) => t.ownerId === m.id);
    const myGoals = goals
      .filter((g) => g.userId === m.id && g.target > 0 && (GOAL_METRICS as readonly string[]).includes(g.metric))
      .map((g) => {
        const metric = g.metric as GoalMetric;
        const target = scaledTarget(g.target, range);
        const actual = metricValue(now, metric);
        return { metric, label: GOAL_LABELS[metric], target, actual, met: actual >= target };
      })
      .sort((a, b) => GOAL_METRICS.indexOf(a.metric) - GOAL_METRICS.indexOf(b.metric));
    return {
      id: m.id,
      name: m.name,
      ...now,
      open: mine.length,
      overdue: mine.filter((t) => t.dueDate < today).length,
      previous: totalsFor(m.id, events, done, prev),
      goals: myGoals,
    };
  });

  // Team totals add up the listed members, so a salesperson who sees only themselves never sees others' numbers.
  const sum = (pick: (t: Totals) => number, which: "now" | "prev") => rows.reduce((n, r) => n + pick(which === "now" ? r : r.previous), 0);
  const byAction: Partial<Record<ActivityAction, number>> = {};
  for (const r of rows) for (const [a, n] of Object.entries(r.byAction)) byAction[a as ActivityAction] = (byAction[a as ActivityAction] ?? 0) + (n ?? 0);
  const prevByAction: Partial<Record<ActivityAction, number>> = {};
  for (const r of rows) for (const [a, n] of Object.entries(r.previous.byAction)) prevByAction[a as ActivityAction] = (prevByAction[a as ActivityAction] ?? 0) + (n ?? 0);

  // Human versus automated across the range. Human work is limited to listed members; Grove's own work belongs to nobody.
  const origin = { human: 0, automated: 0, untracked: 0 };
  for (const e of events) {
    if (!inRange(e.day, range) || (e.action && NOT_ACTIVITIES.has(e.action))) continue;
    const o = originOf(e);
    if (o === "human" && !(e.actorId && memberIds.has(e.actorId))) continue;
    origin[o]++;
  }
  for (const t of done) {
    if (!inRange(t.day, range)) continue;
    if (t.completedBy) {
      if (memberIds.has(t.completedBy)) origin.human++;
    } else origin[t.auto ? "automated" : "untracked"]++;
  }

  return {
    range,
    previousRange: prev,
    fullWeek: isFullWeek(range),
    team: {
      activities: sum((t) => t.activities, "now"),
      tasksCompleted: sum((t) => t.tasksCompleted, "now"),
      byAction,
      open: rows.reduce((n, r) => n + r.open, 0),
      overdue: rows.reduce((n, r) => n + r.overdue, 0),
      previous: { activities: sum((t) => t.activities, "prev"), tasksCompleted: sum((t) => t.tasksCompleted, "prev"), byAction: prevByAction },
      origin,
    },
    members: rows,
  };
}

/** Actions in a stable, readable order for breakdown tables. */
export const BREAKDOWN_ORDER: readonly ActivityAction[] = ACTIVITY_ACTIONS;

/** "+3", "-2" or "same" against last period. */
export function changeLabel(now: number, before: number): string {
  const d = now - before;
  return d === 0 ? "same" : d > 0 ? `+${d}` : `${d}`;
}

/** "Dec 14 to Dec 20, 2026". */
export function rangeLabel(r: DayRange): string {
  const f = (d: string, year: boolean) => new Date(`${d}T12:00:00Z`).toLocaleDateString("en-US", { month: "short", day: "numeric", year: year ? "numeric" : undefined, timeZone: "UTC" });
  return `${f(r.from, false)} to ${f(r.to, true)}`;
}
