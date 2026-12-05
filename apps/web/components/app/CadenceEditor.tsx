"use client";

import { useState } from "react";
import { MAX_CADENCE_STEPS, orderSteps, type Channel } from "@grove/core";
import { saveCadenceAction, saveStageTimingAction } from "../../app/(app)/actions";
import { useAct } from "./useAct";

type Step = { key: number; day: number | ""; channel: Channel };

const CHANNEL_LABEL: Record<Channel, string> = { call: "Call", text: "Text", email: "Email" };
const CHANNEL_COLOR: Record<Channel, string> = { call: "#4FB39C", text: "#E8B33A", email: "#6C8CD5" };

let nextKey = 1;
const withKeys = (list: { day: number; channel: Channel }[]): Step[] => list.map((s) => ({ ...s, key: nextKey++ }));

/** A strip from Day 1 to the last day with a dot per step, so the spacing is easy to see. */
function Timeline({ steps }: { steps: { day: number; channel: Channel }[] }) {
  const ordered = orderSteps(steps);
  const last = Math.max(14, ...ordered.map((s) => s.day));
  return (
    <div className="card p-4" aria-hidden>
      <div className="relative h-14">
        <div className="absolute left-0 right-0 top-6 h-0.5 rounded bg-surface-2" />
        {ordered.map((s, i) => {
          const sameDay = ordered.filter((o, j) => o.day === s.day && j < i).length;
          const left = ((s.day - 1) / Math.max(1, last - 1)) * 100;
          return (
            <div key={`${s.day}-${s.channel}`} className="absolute -translate-x-1/2 text-center" style={{ left: `${left}%`, top: sameDay * 10 }}>
              <span className="mx-auto block h-3.5 w-3.5 translate-y-[18px] rounded-full ring-2 ring-[var(--surface)]" style={{ background: CHANNEL_COLOR[s.channel] }} />
              {sameDay === 0 && <span className="mt-6 block text-[11px] font-semibold text-muted">Day {s.day}</span>}
            </div>
          );
        })}
      </div>
      <div className="mt-3 flex flex-wrap gap-3 text-xs text-muted">
        {(Object.keys(CHANNEL_LABEL) as Channel[]).map((c) => (
          <span key={c} className="inline-flex items-center gap-1.5">
            <span className="h-2.5 w-2.5 rounded-full" style={{ background: CHANNEL_COLOR[c] }} />
            {CHANNEL_LABEL[c]}
          </span>
        ))}
        <span className="ml-auto">No reply after the last step: a &quot;recycle or do not contact&quot; task</span>
      </div>
    </div>
  );
}

export function CadenceEditor({ initial }: { initial: { day: number; channel: Channel }[] }) {
  const { act, pending } = useAct();
  const [steps, setSteps] = useState<Step[]>(() => withKeys(orderSteps(initial)));
  const [saved, setSaved] = useState(() => JSON.stringify(orderSteps(initial)));

  const valid = steps.filter((s): s is Step & { day: number } => typeof s.day === "number" && s.day >= 1 && s.day <= 365);
  const clean = orderSteps(valid.map(({ day, channel }) => ({ day, channel })));
  const dirty = JSON.stringify(clean) !== saved || valid.length !== steps.length;
  const dupes = new Set(clean.map((s) => `${s.day}:${s.channel}`)).size !== clean.length;

  const update = (key: number, patch: Partial<Step>) => setSteps((list) => list.map((s) => (s.key === key ? { ...s, ...patch } : s)));
  const add = () => {
    const lastDay = Math.max(0, ...valid.map((s) => s.day));
    setSteps((list) => [...list, { key: nextKey++, day: Math.min(365, lastDay + 3), channel: "call" }]);
  };

  return (
    <section aria-labelledby="h-steps" className="space-y-3">
      <h2 id="h-steps" className="font-bold">Lead follow-ups</h2>
      <Timeline steps={clean} />
      <ul className="space-y-2">
        {steps.map((s, i) => (
          <li key={s.key} className="card flex flex-wrap items-center gap-2 p-3">
            <span className="w-6 text-sm font-semibold text-muted">{i + 1}.</span>
            <label className="text-sm" htmlFor={`day-${s.key}`}>Day</label>
            <input
              id={`day-${s.key}`}
              type="number"
              min={1}
              max={365}
              inputMode="numeric"
              className="input w-20"
              value={s.day}
              onChange={(e) => update(s.key, { day: e.target.value === "" ? "" : Number(e.target.value) })}
            />
            <label className="sr-only" htmlFor={`ch-${s.key}`}>Channel</label>
            <select id={`ch-${s.key}`} className="input w-auto" value={s.channel} onChange={(e) => update(s.key, { channel: e.target.value as Channel })}>
              {(Object.keys(CHANNEL_LABEL) as Channel[]).map((c) => <option key={c} value={c}>{CHANNEL_LABEL[c]}</option>)}
            </select>
            <button
              type="button"
              className="btn btn-ghost btn-sm ml-auto"
              disabled={steps.length === 1}
              onClick={() => setSteps((list) => list.filter((x) => x.key !== s.key))}
            >
              Remove
            </button>
          </li>
        ))}
      </ul>
      {dupes && <p className="text-sm text-[var(--overdue)]">Two steps use the same day and channel. Change or remove one.</p>}
      <div className="flex flex-wrap gap-2">
        <button type="button" className="btn btn-soft" onClick={add} disabled={steps.length >= MAX_CADENCE_STEPS}>Add step</button>
        <button
          type="button"
          className="btn btn-ghost"
          disabled={!dirty || pending}
          onClick={() => setSteps(withKeys(JSON.parse(saved)))}
        >
          Reset
        </button>
        <button
          type="button"
          className="btn btn-primary ml-auto"
          disabled={!dirty || dupes || valid.length !== steps.length || pending}
          onClick={() =>
            act(
              () => saveCadenceAction({ steps: clean }),
              () => {
                setSaved(JSON.stringify(clean));
                setSteps(withKeys(clean));
              },
            )
          }
        >
          {pending ? "Saving" : "Save cadence"}
        </button>
      </div>
    </section>
  );
}

type Timing = { id: string; label: string; color: string; days: number };

export function StageTimingEditor({ checkins, resurface }: { checkins: Timing[]; resurface: Timing[] }) {
  const { act, pending } = useAct();
  const row = (t: Timing, name: "checkinDays" | "resurfaceDays", text: string, max: number) => (
    <li key={`${name}-${t.id}`} className="card flex flex-wrap items-center gap-2 p-3 text-sm">
      <span className="pill bg-surface-2">
        <span className="h-2 w-2 rounded-full" style={{ background: t.color }} />
        {t.label}
      </span>
      <label htmlFor={`${name}-${t.id}`}>{text}</label>
      <input id={`${name}-${t.id}`} name={`${name}:${t.id}`} type="number" min={7} max={max} required className="input w-24" defaultValue={t.days} />
      <span>days</span>
    </li>
  );
  return (
    <section aria-labelledby="h-timing" className="space-y-3">
      <h2 id="h-timing" className="font-bold">Check-ins and recycling</h2>
      <form
        className="space-y-2"
        action={(f) => {
          const byId = new Map<string, { id: string; checkinDays?: number; resurfaceDays?: number }>();
          for (const [k, v] of f.entries()) {
            const [field, id] = k.split(":");
            if (!id || (field !== "checkinDays" && field !== "resurfaceDays")) continue;
            const entry = byId.get(id) ?? { id };
            entry[field] = Number(v);
            byId.set(id, entry);
          }
          act(() => saveStageTimingAction({ stages: [...byId.values()] }));
        }}
      >
        <ul className="space-y-2">
          {checkins.map((t) => row(t, "checkinDays", "Check in with clients every", 365))}
          {resurface.map((t) => row(t, "resurfaceDays", "Bring leads back as a task after", 730))}
        </ul>
        <p className="text-xs text-muted">A business with its own check-in frequency keeps it. New timing applies to the next check-in or recycle.</p>
        <button className="btn btn-primary" disabled={pending}>{pending ? "Saving" : "Save timing"}</button>
      </form>
    </section>
  );
}
