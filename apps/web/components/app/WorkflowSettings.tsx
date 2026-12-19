"use client";

import { useState } from "react";
import { NumberInput, Select } from "@mantine/core";
import { saveWorkflowSettingsAction } from "../../app/(app)/actions";
import { useAct } from "./useAct";

type Step = { key: string; title: string; phase: string; assign: { to: "owner" | "user"; userId: string | null }; dueDays: number; requiresUrl?: "demo" | "live" };
const OWNER = "__owner__";

/** Who does each step and how many days it gets. "Business owner" means the step moves with the business. */
export function WorkflowSettings({ phases, steps, members }: { phases: { key: string; label: string }[]; steps: Step[]; members: { id: string; name: string }[] }) {
  const { act, pending } = useAct();
  const [rows, setRows] = useState(steps.map((s) => ({ key: s.key, who: s.assign.to === "owner" ? OWNER : s.assign.userId ?? "", dueDays: s.dueDays })));
  const set = (key: string, patch: Partial<(typeof rows)[number]>) => setRows((r) => r.map((x) => (x.key === key ? { ...x, ...patch } : x)));
  const options = [{ value: OWNER, label: "Business owner" }, { value: "", label: "Whoever starts it" }, ...members.map((m) => ({ value: m.id, label: m.name }))];
  const save = () =>
    act(() =>
      saveWorkflowSettingsAction({
        steps: rows.map((r) => ({ key: r.key, to: r.who === OWNER ? ("owner" as const) : ("user" as const), userId: r.who === OWNER || r.who === "" ? null : r.who, dueDays: r.dueDays })),
      }),
    );
  return (
    <div className="space-y-6">
      {phases.map((p) => (
        <section key={p.key} className="card space-y-3 p-5" aria-labelledby={`ph-${p.key}`}>
          <h2 id={`ph-${p.key}`} className="font-bold">{p.label}</h2>
          {steps.filter((s) => s.phase === p.key).map((s) => {
            const r = rows.find((x) => x.key === s.key)!;
            return (
              <div key={s.key} className="grid items-end gap-3 sm:grid-cols-[1fr_12rem_7rem]">
                <p className="text-sm font-semibold">
                  {s.title}
                  {s.requiresUrl && <span className="ml-2 text-xs font-normal text-muted">finished with a {s.requiresUrl === "live" ? "live" : "demo"} link</span>}
                </p>
                <Select label="Who" size="sm" data={options} value={r.who} allowDeselect={false} onChange={(v) => set(s.key, { who: v ?? OWNER })} />
                <NumberInput label="Days" size="sm" min={0} max={365} allowDecimal={false} allowNegative={false} value={r.dueDays} onChange={(v) => set(s.key, { dueDays: typeof v === "number" ? v : Number(v) || 0 })} />
              </div>
            );
          })}
        </section>
      ))}
      <button type="button" className="btn btn-primary" disabled={pending} onClick={save}>{pending ? "Saving..." : "Save workflow"}</button>
    </div>
  );
}
