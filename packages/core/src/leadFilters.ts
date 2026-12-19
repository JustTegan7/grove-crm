// Smart filters for the Businesses list. Pure: parses URL params and builds them back.
import { TIERS, type Tier } from "./types";

/** Fields a lead can be missing. "reach" means no phone, no email and no socials. */
export const MISSING_FIELDS = ["address", "phone", "email", "contactName", "website", "social", "reach"] as const;
export type MissingField = (typeof MISSING_FIELDS)[number];

export const MISSING_LABELS: Record<MissingField, string> = {
  address: "No address",
  phone: "No phone",
  email: "No email",
  contactName: "No contact name",
  website: "No website",
  social: "No socials",
  reach: "No way to reach",
};

export const FOLLOW_UPS = ["overdue", "today", "week", "none"] as const;
export type FollowUp = (typeof FOLLOW_UPS)[number];

export const FOLLOW_UP_LABELS: Record<FollowUp, string> = {
  overdue: "Overdue",
  today: "Due today",
  week: "Due this week",
  none: "No follow-up set",
};

/** Owner filter value for website leads nobody has claimed yet. */
export const UNCLAIMED_OWNER = "unclaimed";

export const SORTS = ["next", "name", "recent", "city", "owner"] as const;
export type LeadSort = (typeof SORTS)[number];
export const SORT_LABELS: Record<LeadSort, string> = {
  next: "Next follow-up",
  name: "Name A to Z",
  recent: "Newest first",
  city: "Area A to Z",
  owner: "Owner (unclaimed first)",
};

export type LeadFilters = {
  q?: string;
  stageId?: string;
  /** A member id, or UNCLAIMED_OWNER. */
  ownerId?: string;
  /** Area: the city Grove reads from the address. */
  city?: string;
  tier?: Tier;
  sort: LeadSort;
  missing: MissingField[];
  /** all: every chosen field is missing. any: at least one is. */
  match: "all" | "any";
  followUp?: FollowUp;
  /** Address saved but the map lookup could not find it. */
  pinNotFound: boolean;
};

type Params = Record<string, string | string[] | undefined>;

function one(v: string | string[] | undefined): string | undefined {
  const s = Array.isArray(v) ? v[0] : v;
  return s?.trim() || undefined;
}

function many(v: string | string[] | undefined): string[] {
  const list = Array.isArray(v) ? v : v ? [v] : [];
  return list.flatMap((s) => s.split(",")).map((s) => s.trim()).filter(Boolean);
}

export function parseLeadFilters(sp: Params): LeadFilters {
  const missing = [...new Set(many(sp.missing))].filter((m): m is MissingField => (MISSING_FIELDS as readonly string[]).includes(m));
  const followUp = one(sp.due);
  const tier = one(sp.tier);
  const sort = one(sp.sort);
  return {
    q: one(sp.q)?.slice(0, 100),
    stageId: one(sp.stage),
    ownerId: one(sp.owner),
    city: one(sp.area)?.slice(0, 80),
    tier: tier && (TIERS as readonly string[]).includes(tier) ? (tier as Tier) : undefined,
    sort: sort && (SORTS as readonly string[]).includes(sort) ? (sort as LeadSort) : "next",
    missing,
    match: one(sp.match) === "any" ? "any" : "all",
    followUp: followUp && (FOLLOW_UPS as readonly string[]).includes(followUp) ? (followUp as FollowUp) : undefined,
    pinNotFound: one(sp.pin) === "notfound",
  };
}

/** Builds the query string for a filter set, leaving defaults out so links stay short. */
export function leadFiltersQuery(f: LeadFilters): string {
  const p = new URLSearchParams();
  if (f.q) p.set("q", f.q);
  if (f.stageId) p.set("stage", f.stageId);
  if (f.ownerId) p.set("owner", f.ownerId);
  if (f.city) p.set("area", f.city);
  if (f.tier) p.set("tier", f.tier);
  if (f.sort !== "next") p.set("sort", f.sort);
  if (f.missing.length) p.set("missing", f.missing.join(","));
  if (f.missing.length > 1 && f.match === "any") p.set("match", "any");
  if (f.followUp) p.set("due", f.followUp);
  if (f.pinNotFound) p.set("pin", "notfound");
  const s = p.toString();
  return s ? `?${s}` : "";
}

export function toggleMissing(f: LeadFilters, field: MissingField): LeadFilters {
  const missing = f.missing.includes(field) ? f.missing.filter((m) => m !== field) : [...f.missing, field];
  return { ...f, missing };
}

/** True when anything beyond search and sort narrows the list. */
export function hasSmartFilters(f: LeadFilters): boolean {
  return Boolean(f.stageId || f.ownerId || f.city || f.tier || f.missing.length || f.followUp || f.pinNotFound);
}

export function clearSmartFilters(f: LeadFilters): LeadFilters {
  return { q: f.q, sort: f.sort, missing: [], match: "all", pinNotFound: false };
}

/** How many filters are on, for the Filters button badge. Search and sort do not count. */
export function activeFilterCount(f: LeadFilters): number {
  return [f.stageId, f.ownerId, f.city, f.tier, f.followUp].filter(Boolean).length + f.missing.length + (f.pinNotFound ? 1 : 0);
}

