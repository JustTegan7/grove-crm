"use client";

import { Switch } from "@mantine/core";
import { useState } from "react";
import { checkRepliesNowAction, disconnectGoogleAction, saveEmailFooterAction, setContactAutoEmailAction, setWorkspaceAutoEmailAction } from "../../app/(app)/actions";
import { useAct } from "./useAct";

export function AutoEmailSwitch({ on }: { on: boolean }) {
  const { act, pending } = useAct();
  const [value, setValue] = useState(on);
  return (
    <Switch
      checked={value}
      disabled={pending}
      size="md"
      label="Send email follow-ups automatically"
      description="Applies to every business unless it is switched to manual."
      onChange={(e) => {
        const next = e.currentTarget.checked;
        setValue(next);
        act(() => setWorkspaceAutoEmailAction(next), undefined, () => setValue(!next));
      }}
    />
  );
}

export function ContactAutoEmailSwitch({ id, on, workspaceOn, hasEmail = true }: { id: string; on: boolean; workspaceOn: boolean; hasEmail?: boolean }) {
  const { act, pending } = useAct();
  const [value, setValue] = useState(on);
  return (
    <Switch
      checked={value}
      disabled={pending}
      size="sm"
      label="Auto email"
      description={!hasEmail ? "Needs an email address" : workspaceOn ? undefined : "Team switch is off"}
      onChange={(e) => {
        const next = e.currentTarget.checked;
        setValue(next);
        act(() => setContactAutoEmailAction(id, next), undefined, () => setValue(!next));
      }}
    />
  );
}

export function DisconnectGoogle() {
  const { act, pending } = useAct();
  return (
    <button
      type="button"
      className="btn btn-ghost btn-sm"
      disabled={pending}
      onClick={() => {
        if (confirm("Disconnect Google? Your email steps will stay as tasks until you connect again.")) act(() => disconnectGoogleAction());
      }}
    >
      Disconnect
    </button>
  );
}

export function FooterEditor({ draft, saved, preview }: { draft: string; saved: boolean; preview: { company: string } }) {
  const { act, pending } = useAct();
  const [text, setText] = useState(draft);
  const shown = text.replaceAll("{{company}}", preview.company);
  return (
    <form className="space-y-3" action={(f) => act(() => saveEmailFooterAction(f))}>
      <div>
        <label htmlFor="footer" className="label">Footer added under every email</label>
        <textarea id="footer" name="footer" rows={3} maxLength={600} required className="input font-mono text-sm" value={text} onChange={(e) => setText(e.target.value)} />
        <p className="mt-1 text-xs text-muted">Keep an opt-out line and your business mailing address. Fields like {"{{company}}"} and {"{{owner}}"} fill in.</p>
      </div>
      <div className="rounded-[var(--radius-sm)] border border-line bg-surface-2 p-3 text-sm" aria-label="Preview">
        <p className="text-muted">Hi Sam,</p>
        <p className="text-muted">...your message...</p>
        <p className="mt-3 whitespace-pre-line border-t border-line pt-3 text-xs">{shown}</p>
      </div>
      {!saved && <p className="text-sm text-[var(--overdue)]">Save a footer before turning on automatic email.</p>}
      <button className="btn btn-primary btn-sm" disabled={pending}>{pending ? "Saving" : "Save footer"}</button>
    </form>
  );
}

export function CheckRepliesButton() {
  const { act, pending } = useAct();
  return (
    <button type="button" className="btn btn-soft btn-sm" disabled={pending} onClick={() => act(() => checkRepliesNowAction())}>
      {pending ? "Checking" : "Check for replies now"}
    </button>
  );
}
