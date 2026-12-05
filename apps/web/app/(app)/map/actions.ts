"use server";

import { getCtx } from "../../../lib/services/ctx";
import { revalidatePath } from "next/cache";
import { ZodError } from "zod";
import { safeMessage } from "../../../lib/safe-error";
import { geocodePending, movePin } from "../../../lib/services/map";
import type { ActionResult } from "../actions";

// Thin wrapper: places the next few addresses on the map.
export async function geocodePendingAction() {
  const ctx = await getCtx();
  try {
    return { ok: true as const, data: await geocodePending(ctx) };
  } catch (e) {
    console.error("geocode failed", e);
    return { ok: false as const, error: "Could not reach the map lookup. Try again in a minute." };
  }
}

export async function movePinAction(id: string, lat: number, lng: number): Promise<ActionResult> {
  const ctx = await getCtx();
  try {
    const res = await movePin(ctx, { id, lat, lng });
    revalidatePath("/map");
    return { ok: true, ...res };
  } catch (e) {
    if (e instanceof ZodError) return { ok: false, error: "That spot is not on the map." };
    return { ok: false, error: safeMessage(e) };
  }
}
