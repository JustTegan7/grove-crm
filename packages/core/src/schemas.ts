import { z } from "zod";
import { isValidPhone, PHONE_ERROR } from "./phone";
import { TIERS } from "./types";

const ymd = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Use a date");
export const optText = (max = 500) =>
  z
    .string()
    .trim()
    .max(max)
    .optional()
    .transform((v) => (v ? v : null));

export const contactFields = {
  name: z.string().trim().min(1, "Business name is required").max(200),
  niche: optText(120),
  source: optText(120),
  contactName: optText(120),
  contactRole: optText(120),
  phone: optText(40),
  email: z
    .string()
    .trim()
    .max(200)
    .optional()
    .transform((v) => (v ? v.toLowerCase() : null))
    .refine((v) => v === null || z.email().safeParse(v).success, "Check the email"),
  website: optText(300),
  social: optText(500),
  address: optText(300),
  tier: z
    .enum(TIERS)
    .optional()
    .or(z.literal("").transform(() => undefined))
    .transform((v) => v ?? null),
  // Add-on keys. The web form sends them joined with "|"; the phone app may send an array.
  addOns: z
    .union([z.array(z.string()), z.string()])
    .optional()
    .transform((v) => (v === undefined ? undefined : (Array.isArray(v) ? v : v.split("|")).map((x) => x.trim()).filter((x) => /^[a-z0-9_]{1,40}$/.test(x)).slice(0, 40))),
  siteUrl: optText(300),
  launchDate: ymd.optional().or(z.literal("").transform(() => undefined)).transform((v) => v ?? null),
  checkinFrequencyDays: z.coerce.number().int().min(7).max(365).optional().or(z.literal("").transform(() => undefined)).transform((v) => v ?? null),
  notes: optText(10000),
};

/** Strict phone check for forms and the phone app. The CSV importer stays lenient so old sheets still import. */
export const phoneInput = z
  .string()
  .trim()
  .max(40)
  .optional()
  .transform((v) => (v ? v : null))
  .refine((v) => v === null || isValidPhone(v), PHONE_ERROR);

export const createContactInput = z.object({
  name: contactFields.name,
  niche: contactFields.niche,
  source: contactFields.source,
  contactName: contactFields.contactName,
  phone: phoneInput,
  email: contactFields.email,
  website: contactFields.website,
  address: contactFields.address,
  ownerId: z.string().min(1).optional(),
  stageId: z.string().uuid().optional(),
});
export type CreateContactInput = z.input<typeof createContactInput>;

export const updateContactInput = z.object({
  id: z.string().uuid(),
  ...contactFields,
  phone: phoneInput,
  // Left out (an older phone app) keeps the saved address. Sent empty clears it.
  address: z
    .string()
    .trim()
    .max(300)
    .optional()
    .transform((v) => (v === undefined ? undefined : v || null)),
});

export const moveStageInput = z.object({ id: z.string().uuid(), stageId: z.string().uuid() });
export const assignOwnerInput = z.object({ id: z.string().uuid(), ownerId: z.string().min(1) });
export const idInput = z.object({ id: z.string().uuid() });

export const createReminderInput = z.object({
  contactId: z.string().uuid().optional().or(z.literal("").transform(() => undefined)),
  title: z.string().trim().min(1, "What should we remind you about?").max(200),
  dueDate: ymd,
  note: optText(1000),
});

// logActivityInput lives in activity.ts with the rest of activity tracking.

export const updateTaskInput = z.object({
  id: z.string().uuid(),
  dueDate: ymd,
  title: z.string().trim().min(1, "Give it a title").max(200).optional(),
  note: optText(1000),
});
