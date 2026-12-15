import { ZodError } from "zod";
import { verifyInbound } from "../../../../lib/inbound-auth";
import { safeMessage } from "../../../../lib/safe-error";
import { createInboundLead, inboundCtx, InboundInProgressError, InboundSetupError } from "../../../../lib/services/inbound";

const MAX_BODY = 32_000;

/**
 * Demo requests from the Evergreen website, server to server only.
 * Headers: X-Grove-Timestamp (unix seconds), X-Grove-Signature (hex HMAC-SHA256 of `${timestamp}.${body}`
 * with GROVE_INBOUND_SECRET), Idempotency-Key. Requests older than 5 minutes are rejected.
 */
export async function POST(request: Request) {
  const secret = process.env.GROVE_INBOUND_SECRET;
  if (!secret) return Response.json({ error: "Inbound leads are not set up." }, { status: 503 });

  const raw = await request.text();
  if (raw.length > MAX_BODY) return Response.json({ error: "Too large." }, { status: 413 });
  const h = request.headers;
  if (!verifyInbound(secret, h.get("x-grove-timestamp"), raw, h.get("x-grove-signature"), Date.now())) {
    return Response.json({ error: "Unauthorized" }, { status: 401 });
  }

  let body: unknown;
  try {
    body = JSON.parse(raw);
  } catch {
    return Response.json({ error: "Body must be JSON." }, { status: 400 });
  }

  try {
    const ctx = await inboundCtx(new Date());
    const out = await createInboundLead(ctx, body, h.get("idempotency-key") ?? "");
    return Response.json(out, { status: out.created ? 201 : 200 });
  } catch (e) {
    if (e instanceof ZodError) return Response.json({ error: e.issues[0]?.message ?? "Check the request." }, { status: 400 });
    if (e instanceof InboundInProgressError) return Response.json({ error: e.message }, { status: 409 });
    if (e instanceof InboundSetupError) {
      console.error(e.message);
      return Response.json({ error: "Inbound leads are not set up." }, { status: 503 });
    }
    return Response.json({ error: safeMessage(e) }, { status: 500 });
  }
}
