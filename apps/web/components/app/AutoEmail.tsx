"use client";

import { Switch } from "@mantine/core";
import { useState } from "react";
import { disconnectGoogleAction, setContactAutoEmailAction, setWorkspaceAutoEmailAction } from "../../app/(app)/actions";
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

export function ContactAutoEmailSwitch({ id, on, workspaceOn }: { id: string; on: boolean; workspaceOn: boolean }) {
  const { act, pending } = useAct();
  const [value, setValue] = useState(on);
  return (
    <Switch
      checked={value}
      disabled={pending}
      size="sm"
      label="Automatic emails"
      description={workspaceOn ? undefined : "Off for the whole team right now"}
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
