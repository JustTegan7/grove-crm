"use client";

import { useState } from "react";
import { MultiSelect, NumberInput, Select, TextInput } from "@mantine/core";
import type { WorkflowDef } from "@grove/core";
import { addStarterStepsAction, createBlankWorkflowAction, saveWorkflowAction } from "../../app/(app)/actions";
import { useAct } from "./useAct";

type Step = WorkflowDef["steps"][number];
type Option = { key: string; label: string };
const OWNER = "__owner__";
const STARTER = "__starter__";

/** A key from a label that is not already taken: "Online store" -> "online_store", "online_store_2". */
function newKey(label: string, taken: string[]) {
  const base = label.toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_|_$/g, "").slice(0, 30) || "item";
  let k = base;
  for (let i = 2; taken.includes(k); i++) k = `${base}_${i}`;
  return k;
}

function OptionList({ title, hint, items, onChange, addLabel }: { title: string; hint: string; items: Option[]; onChange: (v: Option[]) => void; addLabel: string }) {
  return (
    <section id={title.toLowerCase().replace(/[^a-z]+/g, "-")} className="card scroll-mt-20 space-y-3 p-5" aria-label={title}>
      <div>
        <h2 className="font-bold">{title}</h2>
        <p className="text-sm text-muted">{hint}</p>
      </div>
      {items.map((o, i) => (
        <div key={o.key} className="flex items-end gap-2">
          <TextInput className="flex-1" label={i === 0 ? "Name" : undefined} aria-label={`${title} name`} value={o.label} maxLength={60} onChange={(e) => onChange(items.map((x) => (x.key === o.key ? { ...x, label: e.currentTarget.value } : x)))} />
          <button type="button" className="btn btn-ghost btn-sm" aria-label={`Remove ${o.label}`} onClick={() => onChange(items.filter((x) => x.key !== o.key))}>Remove</button>
        </div>
      ))}
      <button type="button" className="btn btn-soft btn-sm" onClick={() => onChange([...items, { key: newKey(`new ${items.length + 1}`, items.map((x) => x.key)), label: "" }])}>{addLabel}</button>
    </section>
  );
}

/**
 * The whole workflow: packages and add-ons, phases, and every step with what it waits on, who does it, how long it
 * gets, whether it needs a link, and which packages or add-ons it is for. Checked again on the server when saved.
 */
export function WorkflowSettings({ name: initialName, def, members, canAddStarter }: { name: string; def: WorkflowDef; members: { id: string; name: string }[]; canAddStarter: boolean }) {
  const { act, pending } = useAct();
  const [name, setName] = useState(initialName);
  const [d, setD] = useState<WorkflowDef>(def);
  const setStep = (key: string, patch: Partial<Step>) => setD((x) => ({ ...x, steps: x.steps.map((s) => (s.key === key ? { ...s, ...patch } : s)) }));
  const who = (s: Step) => (s.assign.to === "owner" ? OWNER : (s.assign.userId ?? STARTER));
  const whoOptions = [{ value: OWNER, label: "Business owner" }, { value: STARTER, label: "Whoever starts it" }, ...members.map((m) => ({ value: m.id, label: m.name }))];
  const allSteps = d.steps.map((s) => ({ value: s.key, label: s.title || s.key }));

  const removeOption = (kind: "packages" | "addOns", next: Option[]) => {
    const keep = new Set(next.map((o) => o.key));
    const field = kind === "packages" ? "forPackages" : "forAddOns";
    setD((x) => ({ ...x, [kind]: next, steps: x.steps.map((s) => ({ ...s, [field]: s[field].filter((k) => keep.has(k)) })) }));
  };
  const moveStep = (key: string, dir: -1 | 1) =>
    setD((x) => {
      const i = x.steps.findIndex((s) => s.key === key);
      const j = i + dir;
      if (j < 0 || j >= x.steps.length) return x;
      const steps = [...x.steps];
      [steps[i], steps[j]] = [steps[j], steps[i]];
      return { ...x, steps };
    });
  const removeStep = (key: string) => setD((x) => ({ ...x, steps: x.steps.filter((s) => s.key !== key).map((s) => ({ ...s, dependsOn: s.dependsOn.filter((k) => k !== key) })) }));
  const addStep = (phase: string) =>
    setD((x) => ({
      ...x,
      steps: [...x.steps, { key: newKey(`step ${x.steps.length + 1}`, x.steps.map((s) => s.key)), title: "", phase, trigger: "signed", dependsOn: [], assign: { to: "owner", userId: null }, dueDays: 2, forPackages: [], forAddOns: [] }],
    }));
  const addPhase = () => setD((x) => ({ ...x, phases: [...x.phases, { key: newKey(`phase ${x.phases.length + 1}`, x.phases.map((p) => p.key)), label: "New phase" }] }));

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end gap-3">
        <TextInput label="Workflow name" value={name} maxLength={80} onChange={(e) => setName(e.currentTarget.value)} />
        {canAddStarter && (
          <button type="button" className="btn btn-soft" disabled={pending} onClick={() => act(() => addStarterStepsAction(), () => window.location.reload())}>Add the starter packages and steps</button>
        )}
      </div>

      <div className="grid gap-4 md:grid-cols-2">
        <OptionList title="Packages" hint="Matched to a business by its Subscription tier name. No prices here." items={d.packages} onChange={(v) => removeOption("packages", v)} addLabel="Add a package" />
        <OptionList title="Add-ons" hint="Picked per business under Site and plan." items={d.addOns} onChange={(v) => removeOption("addOns", v)} addLabel="Add an add-on" />
      </div>

      {d.phases.map((p) => {
        const steps = d.steps.filter((s) => s.phase === p.key);
        return (
          <section key={p.key} className="card space-y-4 p-5" aria-label={p.label}>
            <div className="flex flex-wrap items-end gap-2">
              <TextInput label="Phase" value={p.label} maxLength={80} onChange={(e) => { const v = e.currentTarget.value; setD((x) => ({ ...x, phases: x.phases.map((y) => (y.key === p.key ? { ...y, label: v } : y)) })); }} />
              {steps.length === 0 && d.phases.length > 1 && (
                <button type="button" className="btn btn-ghost btn-sm" onClick={() => setD((x) => ({ ...x, phases: x.phases.filter((y) => y.key !== p.key) }))}>Remove phase</button>
              )}
            </div>
            {steps.map((s) => (
              <div key={s.key} className="space-y-3 rounded-[var(--radius-sm)] border border-line p-4">
                <div className="flex flex-wrap items-end gap-2">
                  <TextInput className="min-w-[14rem] flex-1" label="Step" value={s.title} maxLength={200} onChange={(e) => setStep(s.key, { title: e.currentTarget.value })} />
                  <button type="button" className="btn btn-ghost btn-sm" aria-label={`Move ${s.title} up`} onClick={() => moveStep(s.key, -1)}>Up</button>
                  <button type="button" className="btn btn-ghost btn-sm" aria-label={`Move ${s.title} down`} onClick={() => moveStep(s.key, 1)}>Down</button>
                  <button type="button" className="btn btn-ghost btn-sm" aria-label={`Remove ${s.title}`} onClick={() => removeStep(s.key)}>Remove</button>
                </div>
                <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
                  <Select label="Phase" data={d.phases.map((x) => ({ value: x.key, label: x.label }))} value={s.phase} allowDeselect={false} onChange={(v) => v && setStep(s.key, { phase: v })} />
                  <Select label="Starts" data={[{ value: "start", label: "When the workflow starts" }, { value: "signed", label: "After they become a client" }]} value={s.trigger} allowDeselect={false} onChange={(v) => v && setStep(s.key, { trigger: v as Step["trigger"] })} />
                  <Select label="Who" data={whoOptions} value={who(s)} allowDeselect={false} onChange={(v) => setStep(s.key, { assign: v === OWNER ? { to: "owner", userId: null } : { to: "user", userId: v === STARTER || !v ? null : v } })} />
                  <NumberInput label="Days to finish" min={0} max={365} allowDecimal={false} allowNegative={false} value={s.dueDays} onChange={(v) => setStep(s.key, { dueDays: typeof v === "number" ? v : Number(v) || 0 })} />
                </div>
                <MultiSelect label="Waits on" placeholder="Nothing" data={allSteps.filter((o) => o.value !== s.key)} value={s.dependsOn} onChange={(v) => setStep(s.key, { dependsOn: v })} searchable />
                <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
                  <MultiSelect label="Only for packages" placeholder="Every package" data={d.packages.map((o) => ({ value: o.key, label: o.label || o.key }))} value={s.forPackages} onChange={(v) => setStep(s.key, { forPackages: v })} />
                  <MultiSelect label="Only with add-ons" placeholder="No add-on needed" data={d.addOns.map((o) => ({ value: o.key, label: o.label || o.key }))} value={s.forAddOns} onChange={(v) => setStep(s.key, { forAddOns: v })} />
                  <Select label="Finished with a link" data={[{ value: "", label: "No link" }, { value: "demo", label: "Demo link" }, { value: "live", label: "Live site link" }]} value={s.requiresUrl ?? ""} allowDeselect={false} onChange={(v) => setStep(s.key, { requiresUrl: v ? (v as "demo" | "live") : undefined })} />
                  <Select
                    label="Counts as"
                    data={[{ value: "", label: "A finished task" }, { value: "demo.completed", label: "Demo completed" }, { value: "client.onboarded", label: "Client onboarded" }, { value: "site.launched", label: "Website launched" }]}
                    value={s.action ?? ""}
                    allowDeselect={false}
                    onChange={(v) => setStep(s.key, { action: v ? (v as Step["action"]) : undefined })}
                  />
                </div>
              </div>
            ))}
            <button type="button" className="btn btn-soft btn-sm" onClick={() => addStep(p.key)}>Add a step to {p.label || "this phase"}</button>
          </section>
        );
      })}

      <div className="flex flex-wrap gap-2">
        <button type="button" className="btn btn-ghost" onClick={addPhase}>Add a phase</button>
        <button type="button" className="btn btn-primary" disabled={pending} onClick={() => act(() => saveWorkflowAction({ name, definition: d }))}>{pending ? "Saving..." : "Save workflow"}</button>
      </div>
    </div>
  );
}

export function CreateWorkflow() {
  const { act, pending } = useAct();
  return (
    <button type="button" className="btn btn-primary" disabled={pending} onClick={() => act(() => createBlankWorkflowAction(), () => window.location.reload())}>
      Create a workflow
    </button>
  );
}
