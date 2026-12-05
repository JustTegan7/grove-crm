import { cookies } from "next/headers";
import { getCtx } from "../../../../lib/services/ctx";
import { exchangeCode, GoogleError, siteOrigin } from "../../../../lib/google";
import { saveGoogleConnection } from "../../../../lib/services/autoEmail";

const back = (status: string) => Response.redirect(`${siteOrigin()}/email?google=${status}`, 302);

export async function GET(request: Request) {
  const ctx = await getCtx();
  const url = new URL(request.url);
  const jar = await cookies();
  const saved = jar.get("grove_google_state")?.value ?? "";
  jar.delete({ name: "grove_google_state", path: "/api/google" });
  const [state, userId] = saved.split(".");
  if (!state || state !== url.searchParams.get("state") || userId !== ctx.userId) return back("expired");
  if (url.searchParams.get("error")) return back("cancelled");
  const code = url.searchParams.get("code");
  if (!code) return back("cancelled");
  try {
    const { refreshToken, email, canRead } = await exchangeCode(code);
    await saveGoogleConnection(ctx.userId, email, refreshToken, canRead);
    return back("connected");
  } catch (e) {
    console.error("Google connect failed", e);
    return back(e instanceof GoogleError && e.code === "missing_scope" ? "scope" : "failed");
  }
}
