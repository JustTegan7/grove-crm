import { z } from "zod";

// Map helpers. Pure functions: the web app does the geocoder calls.

export interface LatLng {
  lat: number;
  lng: number;
}

/**
 * The address as sent to the geocoder. Suite and unit numbers are dropped because
 * street geocoders match the building, and they often fail on "Ste 101".
 */
export function geocodeQuery(address: string | null | undefined): string {
  return (address ?? "")
    .replace(/[\r\n]+/g, ", ")
    .replace(/(,?\s*)(suite|ste\.?|unit|apt\.?|bldg\.?|building|#)\s*[\w-]+/gi, "")
    .replace(/\s*,\s*(,\s*)+/g, ", ")
    .replace(/\s+/g, " ")
    .replace(/^[\s,]+|[\s,]+$/g, "")
    .trim();
}

/** True when the address has changed since the last geocode attempt, so it needs one. */
export function needsGeocode(c: { address: string | null; geocodedAddress: string | null }): boolean {
  return !!c.address?.trim() && c.address !== c.geocodedAddress;
}

/** Map coordinates that belong to the current address, or null. */
export function pointOf(c: { address: string | null; geocodedAddress: string | null; lat: number | null; lng: number | null }): LatLng | null {
  if (!c.address || c.address !== c.geocodedAddress || c.lat == null || c.lng == null) return null;
  return { lat: c.lat, lng: c.lng };
}

/** Straight-line distance in miles. */
export function distanceMiles(a: LatLng, b: LatLng): number {
  const r = 3958.8;
  const rad = (d: number) => (d * Math.PI) / 180;
  const dLat = rad(b.lat - a.lat);
  const dLng = rad(b.lng - a.lng);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * r * Math.asin(Math.min(1, Math.sqrt(h)));
}

/** "0.3 mi", "12 mi". */
export function formatMiles(mi: number): string {
  return mi < 10 ? `${mi.toFixed(1)} mi` : `${Math.round(mi)} mi`;
}

/** Opens turn-by-turn directions in Google Maps (the app on phones that have it, the site otherwise). */
export function directionsHref(p: LatLng): string {
  return `https://www.google.com/maps/dir/?api=1&destination=${p.lat},${p.lng}`;
}

/** Opens a map search for a typed address, for businesses that are not placed yet. */
export function mapSearchHref(address: string): string {
  return `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(address)}`;
}

/** A pin placed by hand, for when the address lookup lands on the wrong spot. */
export const movePinInput = z.object({
  id: z.string().uuid(),
  lat: z.coerce.number().min(-90).max(90),
  lng: z.coerce.number().min(-180).max(180),
});
