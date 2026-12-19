"use client";

import { Select } from "@mantine/core";
import { cancelWorkflowAction, reassignTaskAction, requestDemoAction } from "../../app/(app)/actions";
import { useAct } from "./useAct";

type Step = {
  key: string;
  title: string;
  status: "waiting" | "ready" | "done" | "skipped";
  url: string | null;
  taskId: string | null;
  ownerId: string | null;
  dueDate: string | null;
  blockedReason: string | null;
  completedBy: string | null;
  waitingOn: string[];
  notInPackage?: boolean;
};
export type RunView = { id: string; status: "active" | "completed" | "cancelled"; signed: boolean; packageLabel?: string | null; addOnLabels?: string[]; phases: { key: string; label: string; steps: Step[] }[] };
type Member = { id: string; name: string };

const PILL: Record<Step["status"], { label: string; cls: string }> = {
  done: { label: "Done", cls: "bg-accent text-accent-fg" },
  ready: { label: "To do", cls: "bg-today/15 text-today" },
  waiting: { label: "Waiting", cls: "bg-surface-2 text-muted" },
  skipped: { label: "Skipped", cls: "bg-surface-2 text-muted line-through" },
};
const short = (d: string) => new Date(`${d}T12:00:00Z`).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });

/** The fulfillment workflow on a business: Request demo, then every step by phase with who has it and what it waits on. */
export function WorkflowPanel({ contactId, run, available, members, canManage, canAssign }: { contactId: string; run: RunView | null; available: boolean; members: Member[]; canManage: boolean; canAssign: boolean }) {
  const { act, pending } = useAct();
  if (!available) return null;
  const name = (id: string | null) => members.find((m) => m.id === id)?.name ?? "";
  const active = run?.status === "active";
  const total = run ? run.phases.flatMap((p) => p.steps).filter((s) => s.status !== "skipped") : [];
  const doneCount = total.filter((s) => s.status === "done").length;

  return (
    <section className="card space-y-4 p-5" aria-labelledby="h-workflow">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 id="h-workflow" className="font-bold">Fulfillment</h2>
          <p className="text-sm text-muted">
            {!run ? "Request a demo to start. Becoming a client starts onboarding on its own." : run.status === "completed" ? "Workflow finished." : `${doneCount} of ${total.length} steps done${run.signed ? "" : ". Onboarding starts when they become a client."}`}
          </p>
        </div>
        {!active && (
          <button type="button" className="btn btn-primary btn-sm" disabled={pending} onClick={() => act(() => requestDemoAction(contactId))}>Request demo</button>
        )}
      </div>
      {run && (
        <>
          {(run.packageLabel || (run.addOnLabels?.length ?? 0) > 0) && (
            <p className="text-sm">
              {run.packageLabel ? <><span className="font-semibold">{run.packageLabel}</span> package</> : "No package set"}
              {run.addOnLabels?.length ? `, with ${run.addOnLabels.join(", ")}` : ""}. Change it under Site and plan and the steps follow.
            </p>
          )}
          <div className="flex h-2 overflow-hidden rounded-full bg-surface-2" role="img" aria-label={`${doneCount} of ${total.length} steps done`}>
            <div className="bg-accent" style={{ width: `${total.length ? (doneCount / total.length) * 100 : 0}%` }} />
          </div>
          <ol className="space-y-4">
            {run.phases.map((p) => (
              <li key={p.key}>
                <h3 className="text-xs font-bold uppercase tracking-wider text-muted">{p.label}</h3>
                <ul className="mt-1 space-y-2">
                  {p.steps.map((s) => (
                    <li key={s.key} className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm">
                      <span className={`pill ${PILL[s.status].cls}`}>{s.notInPackage ? "Not in package" : PILL[s.status].label}</span>
                      <span className={s.status === "done" ? "text-muted" : "font-semibold"}>{s.title}</span>
                      {s.blockedReason && s.status === "ready" && <span className="pill bg-overdue/15 text-overdue" title={s.blockedReason}>Blocked: {s.blockedReason}</span>}
                      {s.url && <a href={s.url} target="_blank" rel="noopener noreferrer" className="underline">{s.url.replace(/^https?:\/\//, "").slice(0, 40)}</a>}
                      {s.status === "ready" && s.dueDate && <span className="text-muted">due {short(s.dueDate)}</span>}
                      {s.status === "done" && s.completedBy && <span className="text-muted">by {name(s.completedBy)}</span>}
                      {s.status === "waiting" && s.waitingOn.length > 0 && <span className="text-muted">Waiting on {s.waitingOn.join(", ")}</span>}
                      {s.status === "ready" && s.taskId && (canAssign ? (
                        <Select
                          size="xs"
                          w={150}
                          aria-label={`Who does ${s.title}`}
                          data={members.map((m) => ({ value: m.id, label: m.name }))}
                          value={s.ownerId}
                          allowDeselect={false}
                          disabled={pending}
                          onChange={(v) => v && v !== s.ownerId && act(() => reassignTaskAction(s.taskId!, v))}
                        />
                      ) : (
                        <span className="text-muted">{name(s.ownerId)}</span>
                      ))}
                    </li>
                  ))}
                </ul>
              </li>
            ))}
          </ol>
          {active && canManage && (
            <button type="button" className="btn btn-ghost btn-sm" disabled={pending} onClick={() => window.confirm("Stop this workflow? Open workflow tasks are removed.") && act(() => cancelWorkflowAction(run.id))}>Stop workflow</button>
          )}
        </>
      )}
    </section>
  );
}
