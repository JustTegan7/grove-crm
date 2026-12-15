import { describe, expect, it } from "vitest";
import { signInbound, verifyInbound } from "./inbound-auth";

const secret = "test-secret";
const now = 1_800_000_000_000;
const ts = "1800000000";
const body = JSON.stringify({ email: "a@b.co" });

describe("inbound signature", () => {
  it("accepts a correct signature, with or without the sha256= prefix", () => {
    const sig = signInbound(secret, ts, body);
    expect(verifyInbound(secret, ts, body, sig, now)).toBe(true);
    expect(verifyInbound(secret, ts, body, `sha256=${sig}`, now)).toBe(true);
  });
  it("rejects a changed body, wrong secret, or missing headers", () => {
    const sig = signInbound(secret, ts, body);
    expect(verifyInbound(secret, ts, body + " ", sig, now)).toBe(false);
    expect(verifyInbound("other", ts, body, sig, now)).toBe(false);
    expect(verifyInbound(secret, null, body, sig, now)).toBe(false);
    expect(verifyInbound(secret, ts, body, "zz", now)).toBe(false);
    expect(verifyInbound("", ts, body, sig, now)).toBe(false);
  });
  it("rejects requests older than 5 minutes, even when signed", () => {
    const old = String(1_800_000_000 - 301);
    expect(verifyInbound(secret, old, body, signInbound(secret, old, body), now)).toBe(false);
  });
});
