import { describe, expect, it } from "vitest";
import { distanceMiles, formatMiles, geocodeQuery, needsGeocode, pointOf } from "./geo";

describe("geo", () => {
  it("cleans addresses for the geocoder", () => {
    expect(geocodeQuery("1234 Main St Ste 101, Everett, WA 98201")).toBe("1234 Main St, Everett, WA 98201");
    expect(geocodeQuery("500 Pine Ave #4\nMill Creek WA")).toBe("500 Pine Ave, Mill Creek WA");
    expect(geocodeQuery("  , 10 Elm Rd, , Lynnwood ,")).toBe("10 Elm Rd, Lynnwood");
  });

  it("knows when an address needs a geocode and when coordinates are current", () => {
    expect(needsGeocode({ address: "1 A St", geocodedAddress: null })).toBe(true);
    expect(needsGeocode({ address: "1 A St", geocodedAddress: "1 A St" })).toBe(false);
    expect(needsGeocode({ address: null, geocodedAddress: null })).toBe(false);
    expect(pointOf({ address: "2 B St", geocodedAddress: "1 A St", lat: 47, lng: -122 })).toBeNull();
    expect(pointOf({ address: "1 A St", geocodedAddress: "1 A St", lat: null, lng: null })).toBeNull();
    expect(pointOf({ address: "1 A St", geocodedAddress: "1 A St", lat: 47, lng: -122 })).toEqual({ lat: 47, lng: -122 });
  });

  it("measures miles", () => {
    // Everett to Mill Creek is roughly 7 miles.
    const d = distanceMiles({ lat: 47.979, lng: -122.202 }, { lat: 47.86, lng: -122.204 });
    expect(d).toBeGreaterThan(7);
    expect(d).toBeLessThan(9);
    expect(formatMiles(0.34)).toBe("0.3 mi");
    expect(formatMiles(12.6)).toBe("13 mi");
  });
});

describe("movePinInput", () => {
  it("accepts a real spot and rejects off-map numbers", async () => {
    const { movePinInput } = await import("./geo");
    expect(movePinInput.safeParse({ id: "00000000-0000-7000-8000-000000000001", lat: 47.9, lng: -122.2 }).success).toBe(true);
    expect(movePinInput.safeParse({ id: "00000000-0000-7000-8000-000000000001", lat: 95, lng: -122.2 }).success).toBe(false);
  });
});
