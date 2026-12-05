import "server-only";
import { and, asc, eq, isNotNull, isNull, sql } from "drizzle-orm";
import { contacts } from "@grove/db";
import { geocodeQuery, movePinInput, needsGeocode, pointOf, type LatLng } from "@grove/core";
import { db } from "../db";
import type { Ctx } from "./ctx";
import { visibleContacts } from "./contacts";

const MAP_LIMIT = 3000;
/** Addresses placed per call. The map page keeps calling until none are left. */
const GEOCODE_BATCH = 12;
const UA = "Grove CRM (thegrovecms.com)";

/** Every business this member can see, with what the map needs. */
export async function mapData(ctx: Ctx) {
  const rows = await db()
    .select({
      id: contacts.id,
      name: contacts.name,
      niche: contacts.niche,
      contactName: contacts.contactName,
      contactRole: contacts.contactRole,
      phone: contacts.phone,
      address: contacts.address,
      geocodedAddress: contacts.geocodedAddress,
      lat: contacts.lat,
      lng: contacts.lng,
      stageId: contacts.stageId,
      ownerId: contacts.ownerId,
      lastActivityAt: contacts.lastActivityAt,
    })
    .from(contacts)
    .where(and(eq(contacts.workspaceId, ctx.workspace.id), isNull(contacts.deletedAt), visibleContacts(ctx)))
    .orderBy(asc(contacts.name))
    .limit(MAP_LIMIT);

  let pending = 0;
  let notFound = 0;
  let noAddress = 0;
  const points = [];
  for (const r of rows) {
    const p = pointOf(r);
    if (p) {
      points.push({
        id: r.id,
        name: r.name,
        niche: r.niche,
        contactName: r.contactName,
        contactRole: r.contactRole,
        phone: r.phone,
        address: r.address!,
        stageId: r.stageId,
        ownerId: r.ownerId,
        lastActivityOn: r.lastActivityAt ? r.lastActivityAt.toISOString().slice(0, 10) : null,
        ...p,
      });
    } else if (!r.address?.trim()) noAddress++;
    else if (needsGeocode(r)) pending++;
    else notFound++;
  }
  const missing = rows.filter((r) => r.address?.trim() && !needsGeocode(r) && !pointOf(r)).slice(0, 50).map((r) => ({ id: r.id, name: r.name, address: r.address! }));
  return { points, pending, notFound, noAddress, missing };
}

async function fetchJson(url: string): Promise<unknown> {
  const res = await fetch(url, { headers: { "User-Agent": UA, Accept: "application/json" }, signal: AbortSignal.timeout(8000), cache: "no-store" });
  if (!res.ok) throw new Error(`Geocoder returned ${res.status}`);
  return res.json();
}

/** US Census geocoder: free, no key, matches US street addresses. */
async function census(q: string): Promise<LatLng | null> {
  const url = `https://geocoding.geo.census.gov/geocoder/locations/onelineaddress?benchmark=Public_AR_Current&format=json&address=${encodeURIComponent(q)}`;
  const data = (await fetchJson(url)) as { result?: { addressMatches?: { coordinates?: { x: number; y: number } }[] } };
  const c = data.result?.addressMatches?.[0]?.coordinates;
  return c && Number.isFinite(c.x) && Number.isFinite(c.y) ? { lat: c.y, lng: c.x } : null;
}

/** OpenStreetMap Nominatim, for addresses Census cannot match (a business name, a city only). One request a second, per their policy. */
async function nominatim(q: string): Promise<LatLng | null> {
  const url = `https://nominatim.openstreetmap.org/search?format=jsonv2&limit=1&countrycodes=us&q=${encodeURIComponent(q)}`;
  const data = (await fetchJson(url)) as { lat: string; lon: string }[];
  const hit = data[0];
  return hit ? { lat: Number(hit.lat), lng: Number(hit.lon) } : null;
}

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * Places the next few businesses whose address changed since their last geocode.
 * A lookup that errors (network, rate limit) is left for the next call instead of being marked not found.
 */
export async function geocodePending(ctx: Ctx) {
  const scope = and(
    eq(contacts.workspaceId, ctx.workspace.id),
    isNull(contacts.deletedAt),
    visibleContacts(ctx),
    isNotNull(contacts.address),
    sql`trim(${contacts.address}) <> ''`,
    sql`${contacts.geocodedAddress} is distinct from ${contacts.address}`,
  );
  const batch = await db().select({ id: contacts.id, address: contacts.address }).from(contacts).where(scope).limit(GEOCODE_BATCH);

  const found = await Promise.all(
    batch.map(async (r) => {
      try {
        return { ...r, point: await census(geocodeQuery(r.address)), failed: false };
      } catch {
        return { ...r, point: null, failed: true };
      }
    }),
  );

  let placed = 0;
  let notFound = 0;
  let errors = 0;
  let first = true;
  for (const r of found) {
    let point = r.point;
    let failed = r.failed;
    if (!point) {
      if (!first) await wait(1100);
      first = false;
      try {
        point = await nominatim(geocodeQuery(r.address));
        failed = false;
      } catch {
        // Keep the Census error state. Nothing is saved, so it is retried next time.
      }
    }
    if (failed && !point) {
      errors++;
      continue;
    }
    // Only write if the address is still the one we looked up.
    await db()
      .update(contacts)
      .set({ lat: point?.lat ?? null, lng: point?.lng ?? null, geocodedAddress: r.address })
      .where(and(eq(contacts.id, r.id), eq(contacts.workspaceId, ctx.workspace.id), eq(contacts.address, r.address!)));
    if (point) placed++;
    else notFound++;
  }

  const [{ left }] = await db().select({ left: sql<number>`count(*)::int` }).from(contacts).where(scope);
  // If every lookup errored, stop the loop so the page does not spin.
  return { placed, notFound, errors, left: errors === batch.length && batch.length > 0 ? 0 : left, stalled: errors === batch.length && batch.length > 0 };
}

/**
 * Places a pin by hand. It is saved against the current address, so it stays until the
 * address is edited (a new address gets looked up again).
 */
export async function movePin(ctx: Ctx, raw: unknown) {
  const { id, lat, lng } = movePinInput.parse(raw);
  const [row] = await db()
    .select({ address: contacts.address })
    .from(contacts)
    .where(and(eq(contacts.id, id), eq(contacts.workspaceId, ctx.workspace.id), isNull(contacts.deletedAt), visibleContacts(ctx)));
  if (!row) throw new Error("That business was not found.");
  if (!row.address?.trim()) throw new Error("Add an address to this business first.");
  await db()
    .update(contacts)
    .set({ lat, lng, geocodedAddress: row.address })
    .where(and(eq(contacts.id, id), eq(contacts.workspaceId, ctx.workspace.id)));
  return { message: "Pin moved." };
}
