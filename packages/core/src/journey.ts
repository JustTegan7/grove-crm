/**
 * The customer journey as one progress bar: the lead part of the pipeline, then the phases of the business's
 * fulfillment workflow (data per workspace, never named in code), then ongoing client care.
 * Read from stage group and step statuses only, so it works for any workflow and any stage names.
 */
export type JourneyState = "done" | "current" | "todo";
export type JourneyMark = { key: string; label: string; state: JourneyState; detail?: string };

export type JourneyInput = {
  stageGroup: "active" | "won" | "parked";
  stageLabel: string;
  run: {
    status: "active" | "completed" | "cancelled";
    phases: { key: string; label: string; steps: { status: "waiting" | "ready" | "done" | "skipped" }[] }[];
  } | null;
};

export function journey(input: JourneyInput): JourneyMark[] {
  const { stageGroup, run } = input;
  const runDone = run?.status === "completed";
  const won = stageGroup === "won";
  // Phases with nothing to do for this business (all skipped) are left out.
  const phases = (run?.phases ?? []).filter((p) => p.steps.some((s) => s.status !== "skipped"));
  const currentPhase = runDone ? -1 : phases.findIndex((p) => p.steps.some((s) => s.status === "ready" || s.status === "waiting"));

  const marks: JourneyMark[] = [];
  // The lead part is over once the business is signed or has a workflow (a demo request starts one).
  const leadDone = won || Boolean(run);
  marks.push({ key: "lead", label: "Lead", state: leadDone ? "done" : "current", detail: leadDone ? undefined : input.stageLabel });

  phases.forEach((p, i) => {
    const counted = p.steps.filter((s) => s.status !== "skipped");
    const done = counted.filter((s) => s.status === "done").length;
    const state: JourneyState = runDone || done === counted.length ? "done" : i === currentPhase ? "current" : "todo";
    marks.push({ key: `phase:${p.key}`, label: p.label, state, detail: state === "current" ? `${done} of ${counted.length}` : undefined });
  });

  const clientState: JourneyState = runDone || (won && !run) ? "current" : "todo";
  marks.push({ key: "client", label: "Active client", state: clientState });
  return marks;
}

/** 0 to 100, counting finished marks. Parked businesses keep their progress. */
export function journeyPercent(marks: JourneyMark[]): number {
  if (marks.length < 2) return 0;
  const done = marks.filter((m) => m.state === "done").length;
  const last = marks[marks.length - 1];
  return Math.round(((done + (last.state === "current" ? 1 : 0)) / marks.length) * 100);
}
