"use client";

import { claimLeadAction } from "../../app/(app)/actions";
import { useAct } from "./useAct";

/** Claim an unclaimed website lead. The first person to press it owns the lead. */
export function ClaimButton({ id, name }: { id: string; name: string }) {
  const { act, pending } = useAct();
  return (
    <button type="button" className="btn btn-primary btn-sm" disabled={pending} aria-label={`Claim ${name}`} onClick={() => act(() => claimLeadAction(id))}>
      {pending ? "Claiming..." : "Claim"}
    </button>
  );
}
