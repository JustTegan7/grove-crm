import { createHmac, timingSafeEqual } from "node:crypto";
import { inboundSignedPayload, isFreshTimestamp } from "@grove/core";

/** Hex HMAC-SHA256 of `${timestamp}.${body}`, the value the website sends in X-Grove-Signature. */
export function signInbound(secret: string, timestamp: string, rawBody: string): string {
  return createHmac("sha256", secret).update(inboundSignedPayload(timestamp, rawBody)).digest("hex");
}

/** True only for a fresh timestamp and a matching signature (`sha256=` prefix optional). Constant time compare. */
export function verifyInbound(secret: string, timestamp: string | null, rawBody: string, signature: string | null, nowMs: number): boolean {
  if (!secret || !timestamp || !signature) return false;
  if (!isFreshTimestamp(timestamp, nowMs)) return false;
  const given = signature.trim().replace(/^sha256=/i, "").toLowerCase();
  if (!/^[0-9a-f]{64}$/.test(given)) return false;
  const expected = Buffer.from(signInbound(secret, timestamp, rawBody), "hex");
  return timingSafeEqual(expected, Buffer.from(given, "hex"));
}
