import { z } from "zod";
import { contactFields, optText } from "./schemas";
import type { Ymd } from "./dates";
import type { NewTask } from "./types";

/** Inbound demo requests from the Evergreen website (server to server). */

/** Signed requests older (or further in the future) than this are rejected. */
export const INBOUND_MAX_AGE_SECONDS = 5 * 60;
/** A repeat request from the same email or phone within this many days is logged on the existing business. */
export const INBOUND_DEDUPE_DAYS = 30;

export const ATTRIBUTION_KEYS = [
  "utm_source",
  "utm_medium",
  "utm_campaign",
  "utm_term",
  "utm_content",
  "gclid",
  "gbraid",
  "wbraid",
  "landing_page",
  "form_placement",
] as const;
export type AttributionKey = (typeof ATTRIBUTION_KEYS)[number];

const attributionShape = Object.fromEntries(ATTRIBUTION_KEYS.map((k) => [k, optText(k === "landing_page" ? 2000 : 500)])) as Record<
  AttributionKey,
  ReturnType<typeof optText>
>;

export const inboundLeadInput = z
  .object({
    businessName: optText(200),
    name: optText(120),
    email: contactFields.email,
    // Lenient on purpose: a website lead is never lost over phone formatting.
    phone: optText(40),
    website: optText(300),
    niche: optText(120),
    message: optText(5000),
    attribution: z.object(attributionShape).partial().optional().default({}),
  })
  .refine((v) => v.email !== null || v.phone !== null, { message: "An email or phone is required", path: ["email"] });
export type InboundLeadInput = z.input<typeof inboundLeadInput>;
export type InboundLead = z.output<typeof inboundLeadInput>;

export const idempotencyKey = z.string().trim().min(8, "Idempotency-Key is required").max(200);

/** What HMAC-SHA256 signs: `${timestamp}.${raw body}`. */
export function inboundSignedPayload(timestamp: string, rawBody: string): string {
  return `${timestamp}.${rawBody}`;
}

/** Unix seconds within INBOUND_MAX_AGE_SECONDS of now, either way. */
export function isFreshTimestamp(timestamp: string, nowMs: number, maxAgeSeconds = INBOUND_MAX_AGE_SECONDS): boolean {
  if (!/^\d{9,11}$/.test(timestamp)) return false;
  return Math.abs(nowMs / 1000 - Number(timestamp)) <= maxAgeSeconds;
}

/** Name for the business record: business, then person, then email or phone. */
export function inboundBusinessName(lead: InboundLead): string {
  return lead.businessName ?? lead.name ?? lead.email ?? lead.phone ?? "Website lead";
}

/** Only the attribution fields that were sent, in a fixed order. */
export function cleanAttribution(lead: InboundLead): Partial<Record<AttributionKey, string>> {
  const out: Partial<Record<AttributionKey, string>> = {};
  for (const k of ATTRIBUTION_KEYS) {
    const v = lead.attribution?.[k];
    if (v) out[k] = v;
  }
  return out;
}

/** The activity note logged on the business for each demo request. */
export function inboundNote(lead: InboundLead, repeat: boolean): string {
  const lines = [repeat ? "Requested a demo again from the website." : "Demo request from the website."];
  if (lead.name) lines.push(`Name: ${lead.name}`);
  if (lead.email) lines.push(`Email: ${lead.email}`);
  if (lead.phone) lines.push(`Phone: ${lead.phone}`);
  if (lead.website) lines.push(`Website: ${lead.website}`);
  if (lead.message) lines.push("", `Message: ${lead.message}`);
  const attr = cleanAttribution(lead);
  const keys = Object.keys(attr) as AttributionKey[];
  if (keys.length) lines.push("", "Attribution:", ...keys.map((k) => `${k}: ${attr[k]}`));
  return lines.join("\n");
}

/** The task that puts a demo request on Today: call when there is a phone, otherwise email. */
export function inboundTask(lead: InboundLead, ownerId: string, today: Ymd, repeat: boolean): NewTask {
  const who = lead.name ?? inboundBusinessName(lead);
  return {
    kind: "manual",
    channel: lead.phone ? "call" : "email",
    title: `${repeat ? "Repeat demo request" : "Demo request"}: ${lead.phone ? "call" : "email"} ${who}`,
    dueDate: today,
    cadenceStepId: null,
    ownerId,
  };
}

/** The task the person who claims a website lead gets, due the day they claim it. */
export function claimTask(c: { name: string; contactName: string | null; phone: string | null }, ownerId: string, today: Ymd): NewTask {
  return {
    kind: "manual",
    channel: c.phone ? "call" : "email",
    title: `Demo request: ${c.phone ? "call" : "email"} ${c.contactName ?? c.name}`,
    dueDate: today,
    cadenceStepId: null,
    ownerId,
  };
}
