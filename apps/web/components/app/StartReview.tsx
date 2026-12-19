"use client";

import { useRouter } from "next/navigation";
import { startReviewAction } from "../../app/(app)/actions";
import { useAct } from "./useAct";

/** Opens (or reopens) the review for a week and goes to it. */
export function StartReview({ thisWeekDay, lastWeekDay }: { thisWeekDay: string; lastWeekDay: string }) {
  const { act, pending } = useAct();
  const router = useRouter();
  const go = (day: string) => act(() => startReviewAction(day), (r) => r.id && router.push(`/reviews/${r.id}`));
  return (
    <div className="flex flex-wrap gap-2">
      <button type="button" className="btn btn-primary" disabled={pending} onClick={() => go(lastWeekDay)}>Review last week</button>
      <button type="button" className="btn btn-ghost" disabled={pending} onClick={() => go(thisWeekDay)}>Review this week so far</button>
    </div>
  );
}
