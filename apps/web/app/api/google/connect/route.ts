import { randomBytes } from "node:crypto";
import { cookies } from "next/headers";
import { getCtx } from "../../../../lib/services/ctx";
import { googleAuthUrl, googleEnabled } from "../../../../lib/google";

// Starts "Connect Google". The state value is checked on the way back so the callback cannot be forged.
export async function GET() {
  const ctx = await getCtx();
  if (!googleEnabled()) return new Response("Google sending is not set up yet.", { status: 503 });
  const state = randomBytes(24).toString("base64url");
  (await cookies()).set("grove_google_state", `${state}.${ctx.userId}`, { httpOnly: true, secure: true, sameSite: "lax", path: "/api/google", maxAge: 600 });
  return Response.redirect(googleAuthUrl(state, ctx.email), 302);
}
