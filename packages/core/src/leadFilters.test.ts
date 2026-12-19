import { describe, expect, it } from "vitest";
import { activeFilterCount, clearSmartFilters, hasSmartFilters, leadFiltersQuery, parseLeadFilters, toggleMissing } from "./leadFilters";

describe("lead filters", () => {
  it("parses comma lists and repeated params, dropping unknown values", () => {
    const f = parseLeadFilters({ missing: ["address,phone", "bogus", "address"], due: "overdue", tier: "nope", sort: "zzz" });
    expect(f.missing).toEqual(["address", "phone"]);
    expect(f.followUp).toBe("overdue");
    expect(f.tier).toBeUndefined();
    expect(f.sort).toBe("next");
    expect(f.match).toBe("all");
  });

  it("round trips through the query string", () => {
    const f = parseLeadFilters({ q: "salon", missing: "email,website", match: "any", pin: "notfound", sort: "name" });
    expect(parseLeadFilters(Object.fromEntries(new URLSearchParams(leadFiltersQuery(f).slice(1))))).toEqual(f);
  });

  it("leaves defaults out of links", () => {
    expect(leadFiltersQuery(parseLeadFilters({}))).toBe("");
    expect(leadFiltersQuery(parseLeadFilters({ missing: "phone", match: "any" }))).toBe("?missing=phone");
  });

  it("toggles and clears", () => {
    let f = parseLeadFilters({ q: "auto" });
    expect(hasSmartFilters(f)).toBe(false);
    f = toggleMissing(f, "address");
    expect(f.missing).toEqual(["address"]);
    expect(hasSmartFilters(f)).toBe(true);
    expect(toggleMissing(f, "address").missing).toEqual([]);
    expect(clearSmartFilters({ ...f, followUp: "none" })).toEqual({ q: "auto", sort: "next", missing: [], match: "all", pinNotFound: false });
  });

  it("parses area, owner unclaimed and the new sorts, and round-trips them", () => {
    const f = parseLeadFilters({ area: "Mill Creek", owner: "unclaimed", sort: "city" });
    expect(f).toMatchObject({ city: "Mill Creek", ownerId: "unclaimed", sort: "city" });
    expect(parseLeadFilters({ sort: "owner" }).sort).toBe("owner");
    expect(parseLeadFilters({ sort: "nope" }).sort).toBe("next");
    expect(leadFiltersQuery(f)).toBe("?owner=unclaimed&area=Mill+Creek&sort=city");
    expect(activeFilterCount({ ...f, missing: ["phone"], pinNotFound: true })).toBe(4);
  });
});
