import type { JourneyMark } from "@grove/core";

/** The customer journey as one row of steps. Parked businesses show it greyed out with the stage name. */
export function JourneyBar({ marks, parked }: { marks: JourneyMark[]; parked?: string }) {
  return (
    <div aria-label="Customer journey" className={parked ? "opacity-60" : undefined}>
      <ol className="flex gap-1">
        {marks.map((m) => (
          <li key={m.key} className="min-w-0 flex-1" aria-current={m.state === "current" ? "step" : undefined}>
            <span
              className={`block h-1.5 rounded-full ${m.state === "done" ? "bg-primary" : m.state === "current" ? "bg-accent" : "bg-surface-2"}`}
              aria-hidden
            />
            <span className={`mt-1 block truncate text-[11px] ${m.state === "current" ? "font-bold text-fg" : "text-muted"}`} title={m.label}>
              {m.label}
              {m.detail ? <span className="font-normal text-muted"> · {m.detail}</span> : null}
            </span>
          </li>
        ))}
      </ol>
      {parked && <p className="mt-1 text-xs text-muted">Paused: {parked}</p>}
    </div>
  );
}
