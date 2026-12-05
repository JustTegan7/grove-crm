"use server";

import { getCtx } from "../../../lib/services/ctx";
import { geocodePending } from "../../../lib/services/map";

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
