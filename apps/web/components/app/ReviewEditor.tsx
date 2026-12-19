"use client";

import { useState } from "react";
import { Select, TextInput, Textarea } from "@mantine/core";
import { addCommitmentAction, completeReviewAction, removeCommitmentAction, saveReviewAction } from "../../app/(app)/actions";
import { useAct } from "./useAct";
import { STATUS_PILL } from "./reviewStatus";

type Member = { id: string; name: string };
type Commitment = { id: string; userId: string; text: string; dueDate: string; status: "done" | "open" | "overdue" | "removed" };

const short = (d: string) => new Date(`${d}T12:00:00Z`).toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric", timeZone: "UTC" });

/** Notes for one person's review. Saved with its own button so the meeting can move person by person. */
export function MemberNote({ reviewId, member, initial, canEdit }: { reviewId: string; member: Member; initial: string; canEdit: boolean }) {
  const { act, pending } = useAct();
  const [v, setV] = useState(initial);
  if (!canEdit) return initial ? <p className="whitespace-pre-wrap text-sm">{initial}</p> : <p className="text-sm text-muted">No notes.</p>;
  return (
    <div className="space-y-2">
      <Textarea label={`Notes on ${member.name}'s week`} autosize minRows={2} value={v} onChange={(e) => setV(e.currentTarget.value)} placeholder="Wins, misses, what helped, what got in the way" />
      <button type="button" className="btn btn-soft btn-sm" disabled={pending || v === initial} onClick={() => act(() => saveReviewAction({ id: reviewId, memberNotes: { [member.id]: v } }))}>{pending ? "Saving..." : "Save notes"}</button>
    </div>
  );
}

/** Blockers and meeting notes. */
export function MeetingNotes({ reviewId, blockers, notes, canEdit }: { reviewId: string; blockers: string; notes: string; canEdit: boolean }) {
  const { act, pending } = useAct();
  const [b, setB] = useState(blockers);
  const [n, setN] = useState(notes);
  if (!canEdit) {
    return (
      <div className="grid gap-4 md:grid-cols-2">
        <div><h3 className="text-sm font-bold">Blockers</h3><p className="mt-1 whitespace-pre-wrap text-sm">{blockers || <span className="text-muted">None noted.</span>}</p></div>
        <div><h3 className="text-sm font-bold">Meeting notes</h3><p className="mt-1 whitespace-pre-wrap text-sm">{notes || <span className="text-muted">None.</span>}</p></div>
      </div>
    );
  }
  return (
    <div className="space-y-3">
      <div className="grid gap-4 md:grid-cols-2">
        <Textarea label="Blockers" description="What is stuck and who can help" autosize minRows={3} value={b} onChange={(e) => setB(e.currentTarget.value)} />
        <Textarea label="Meeting notes" description="Decisions and anything worth keeping" autosize minRows={3} value={n} onChange={(e) => setN(e.currentTarget.value)} />
      </div>
      <button type="button" className="btn btn-soft btn-sm" disabled={pending || (b === blockers && n === notes)} onClick={() => act(() => saveReviewAction({ id: reviewId, blockers: b, notes: n }))}>{pending ? "Saving..." : "Save"}</button>
    </div>
  );
}

/** Commitments for next week. Adding one creates a task for that person right away. */
export function Commitments({ reviewId, members, commitments, defaultDue, today, canEdit }: { reviewId: string; members: Member[]; commitments: Commitment[]; defaultDue: string; today: string; canEdit: boolean }) {
  const { act, pending } = useAct();
  const [who, setWho] = useState<string | null>(members[0]?.id ?? null);
  const [text, setText] = useState("");
  const [due, setDue] = useState(defaultDue);
  const name = (id: string) => members.find((m) => m.id === id)?.name ?? "Former teammate";
  const add = () => who && act(() => addCommitmentAction({ reviewId, userId: who, text, dueDate: due }), () => setText(""));
  return (
    <div className="space-y-4">
      {commitments.length === 0 ? (
        <p className="text-sm text-muted">No commitments yet.</p>
      ) : (
        <ul className="space-y-2">
          {commitments.map((c) => (
            <li key={c.id} className="flex flex-wrap items-center gap-2 text-sm">
              <span className={`pill ${STATUS_PILL[c.status].cls}`}>{STATUS_PILL[c.status].label}</span>
              <span className="font-semibold">{name(c.userId)}</span>
              <span>{c.text}</span>
              <span className="text-muted">due {short(c.dueDate)}</span>
              {canEdit && c.status !== "done" && (
                <button type="button" className="btn btn-ghost btn-sm" disabled={pending} aria-label={`Remove commitment: ${c.text}`} onClick={() => act(() => removeCommitmentAction(c.id))}>Remove</button>
              )}
            </li>
          ))}
        </ul>
      )}
      {canEdit && (
        <div className="grid items-end gap-3 sm:grid-cols-[10rem_1fr_10rem_auto]">
          <Select label="Who" data={members.map((m) => ({ value: m.id, label: m.name }))} value={who} onChange={setWho} allowDeselect={false} />
          <TextInput label="Will do" placeholder="Book 5 demos" value={text} maxLength={300} onChange={(e) => setText(e.currentTarget.value)} onKeyDown={(e) => e.key === "Enter" && text.trim() && add()} />
          <label className="text-sm font-semibold">
            Due
            <input type="date" className="input mt-1 block w-full" min={today} value={due} onChange={(e) => setDue(e.currentTarget.value)} />
          </label>
          <button type="button" className="btn btn-primary" disabled={pending || !text.trim() || !who} onClick={add}>Add</button>
        </div>
      )}
    </div>
  );
}

export function FinishReview({ reviewId }: { reviewId: string }) {
  const { act, pending } = useAct();
  return (
    <div className="card flex flex-wrap items-center justify-between gap-3 p-5">
      <p className="text-sm text-muted">Finishing saves this week&apos;s numbers and notes to history and locks the review. Commitments stay as tasks.</p>
      <button
        type="button"
        className="btn btn-primary"
        disabled={pending}
        onClick={() => window.confirm("Finish and lock this review?") && act(() => completeReviewAction(reviewId))}
      >
        {pending ? "Saving..." : "Finish review"}
      </button>
    </div>
  );
}
