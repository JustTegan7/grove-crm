"use client";

import { useState } from "react";
import { NumberInput } from "@mantine/core";
import { GOAL_LABELS, GOAL_METRICS, type GoalMetric } from "@grove/core";
import { setGoalsAction } from "../../app/(app)/actions";
import { useAct } from "./useAct";

/** Weekly goals for one teammate. Blank or 0 means no goal for that metric. Owners and managers only. */
export function GoalsEditor({ userId, name, initial }: { userId: string; name: string; initial: Partial<Record<GoalMetric, number>> }) {
  const { act, pending } = useAct();
  const [vals, setVals] = useState<Partial<Record<GoalMetric, number>>>(initial);
  const save = () => act(() => setGoalsAction({ userId, goals: GOAL_METRICS.map((metric) => ({ metric, target: vals[metric] ?? 0 })).filter((g) => g.target > 0) }));
  return (
    <section className="card space-y-4 p-5" aria-labelledby="h-goals">
      <div>
        <h2 id="h-goals" className="font-bold">Weekly goals for {name}</h2>
        <p className="text-sm text-muted">Per Monday to Sunday week. Leave blank for no goal. Only work {name} did counts, never automatic emails or website requests.</p>
      </div>
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
        {GOAL_METRICS.map((m) => (
          <NumberInput
            key={m}
            label={GOAL_LABELS[m]}
            min={0}
            max={10000}
            allowDecimal={false}
            allowNegative={false}
            value={vals[m] ?? ""}
            onChange={(v) => setVals((s) => ({ ...s, [m]: typeof v === "number" ? v : Number(v) || 0 }))}
          />
        ))}
      </div>
      <button type="button" className="btn btn-primary" disabled={pending} onClick={save}>{pending ? "Saving..." : "Save goals"}</button>
    </section>
  );
}
