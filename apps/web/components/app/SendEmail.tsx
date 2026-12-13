"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { sendBusinessEmailAction, setAutoEmailForManyAction } from "../../app/(app)/actions";
import { Modal } from "./Dialogs";
import { useAct } from "./useAct";

export type EmailOption = { id: string; name: string; subject: string; body: string };

/** Opens a window to write or pick a template, then sends from the person's own Google account. */
export function SendEmailButton({ id, business, to, options, footer, company }: { id: string; business: string; to: string; options: EmailOption[]; footer: string | null; company: string }) {
  const { act, pending } = useAct();
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [subject, setSubject] = useState(options[0]?.subject ?? "");
  const [body, setBody] = useState(options[0]?.body ?? "");
  const shownFooter = footer?.replaceAll("{{company}}", company) ?? null;

  return (
    <>
      <button type="button" className="btn btn-primary btn-sm" onClick={() => setOpen(true)}>Send email</button>
      <Modal open={open} onClose={() => setOpen(false)} title={`Email ${business}`}>
        <form
          className="space-y-3"
          onSubmit={(e) => {
            e.preventDefault();
            act(
              () => sendBusinessEmailAction({ id, subject, body }),
              () => {
                setOpen(false);
                router.refresh();
              },
            );
          }}
        >
          <p className="text-sm text-muted">To <span className="font-semibold text-fg">{to}</span>, sent from your own Google account.</p>
          {options.length > 0 && (
            <div>
              <label htmlFor="tpl" className="label">Start from a template</label>
              <select
                id="tpl"
                className="input"
                defaultValue={options[0]?.id}
                onChange={(e) => {
                  const o = options.find((x) => x.id === e.target.value);
                  if (o) {
                    setSubject(o.subject);
                    setBody(o.body);
                  } else {
                    setSubject("");
                    setBody("");
                  }
                }}
              >
                {options.map((o) => <option key={o.id} value={o.id}>{o.name}</option>)}
                <option value="">Blank</option>
              </select>
            </div>
          )}
          <div>
            <label htmlFor="subj" className="label">Subject</label>
            <input id="subj" className="input" value={subject} maxLength={200} required onChange={(e) => setSubject(e.target.value)} />
          </div>
          <div>
            <label htmlFor="body" className="label">Message</label>
            <textarea id="body" className="input" rows={8} maxLength={10000} required value={body} onChange={(e) => setBody(e.target.value)} />
          </div>
          {shownFooter && <p className="whitespace-pre-line border-t border-line pt-3 text-xs text-muted">{shownFooter}</p>}
          <div className="flex justify-end gap-2">
            <button type="button" className="btn btn-ghost btn-sm" onClick={() => setOpen(false)}>Cancel</button>
            <button className="btn btn-primary btn-sm" disabled={pending}>{pending ? "Sending" : "Send"}</button>
          </div>
        </form>
      </Modal>
    </>
  );
}

/** On the Businesses list: switch automatic emails on or off for every business in the current view. */
export function BulkAutoEmail({ ids }: { ids: string[] }) {
  const { act, pending } = useAct();
  const router = useRouter();
  const run = (on: boolean) => {
    const n = ids.length;
    if (!confirm(`Turn automatic emails ${on ? "on" : "off"} for ${n} ${n === 1 ? "business" : "businesses"} in this list?`)) return;
    act(() => setAutoEmailForManyAction(ids, on), () => router.refresh());
  };
  return (
    <span className="ml-auto inline-flex items-center gap-2">
      <span className="text-xs font-semibold uppercase tracking-wider">Automatic emails</span>
      <button type="button" className="btn btn-soft btn-sm" disabled={pending} onClick={() => run(true)}>All on</button>
      <button type="button" className="btn btn-soft btn-sm" disabled={pending} onClick={() => run(false)}>All off</button>
    </span>
  );
}
