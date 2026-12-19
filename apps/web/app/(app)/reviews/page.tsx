import type { Metadata } from "next";
import Link from "next/link";
import { addDays, rangeLabel } from "@grove/core";
import { canSeeAll, getCtx } from "../../../lib/services/ctx";
import { commitmentCounts, listReviews } from "../../../lib/services/reviews";
import { StartReview } from "../../../components/app/StartReview";

export const metadata: Metadata = { title: "Meeting reviews" };

export default async function ReviewsPage() {
  const ctx = await getCtx();
  if (!canSeeAll(ctx)) {
    return (
      <div>
        <h1 className="text-3xl font-bold">Meeting reviews</h1>
        <p className="card mt-6 p-10 text-center text-muted">Meeting reviews show the whole team, so they are for owners and managers in this workspace. Commitments made for you are on your task list.</p>
      </div>
    );
  }
  const rows = await listReviews(ctx);
  const counts = await commitmentCounts(ctx, rows.map((r) => r.id));
  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="text-3xl font-bold">Meeting reviews</h1>
          <p className="mt-1 text-sm text-muted">The weekly team meeting: how the week went, each person, client work, blockers and what everyone commits to next week. Commitments become tasks.</p>
        </div>
        {ctx.role !== "salesperson" && <StartReview thisWeekDay={ctx.today} lastWeekDay={addDays(ctx.today, -7)} />}
      </div>
      {rows.length === 0 ? (
        <p className="card p-10 text-center text-muted">No reviews yet. Start one for last week to try it.</p>
      ) : (
        <ul className="space-y-2">
          {rows.map((r) => (
            <li key={r.id}>
              <Link href={`/reviews/${r.id}`} className="card flex flex-wrap items-center justify-between gap-2 p-4 hover:bg-surface-2">
                <span className="font-semibold">{rangeLabel({ from: r.weekFrom, to: r.weekTo })}</span>
                <span className="flex items-center gap-2 text-sm text-muted">
                  {counts.get(r.id) ?? 0} commitments
                  <span className={`pill ${r.status === "completed" ? "bg-accent text-accent-fg" : "bg-surface-2"}`}>{r.status === "completed" ? "Finished" : "Draft"}</span>
                </span>
              </Link>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
