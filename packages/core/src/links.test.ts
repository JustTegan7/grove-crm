import { describe, expect, it } from "vitest";
import { extractLinks, formatSocials, parseSocials, socialLinks, webHref } from "./links";

describe("webHref", () => {
  it("adds https to bare domains and keeps full links", () => {
    expect(webHref("barclays.com")).toBe("https://barclays.com");
    expect(webHref("www.yelp.com/biz/barclays")).toBe("https://www.yelp.com/biz/barclays");
    expect(webHref(" http://a.co ")).toBe("http://a.co");
  });
  it("rejects unsafe or non-link text", () => {
    for (const v of ["javascript:alert(1)", "file:///etc/passwd", "ftp://a.com", "Yelp page", "", null, undefined, "nodot"]) expect(webHref(v)).toBeNull();
  });
});

describe("extractLinks", () => {
  it("finds links in free text and skips handles and duplicates", () => {
    const r = extractLinks("IG: instagram.com/barclays, (https://facebook.com/barclays). @barclays instagram.com/barclays");
    expect(r.map((l) => l.href)).toEqual(["https://instagram.com/barclays", "https://facebook.com/barclays"]);
  });
});

describe("socials list", () => {
  it("round trips kind and url, one per line", () => {
    const text = formatSocials([
      { kind: "Facebook", url: "https://www.facebook.com/MoonDragonGames" },
      { kind: "Yelp", url: "yelp.com/biz/moon-dragon" },
      { kind: "Instagram", url: "  " },
      { kind: "Other", url: "javascript:alert(1)" },
    ]);
    expect(text).toBe("Facebook: https://www.facebook.com/MoonDragonGames\nYelp: yelp.com/biz/moon-dragon");
    expect(parseSocials(text)).toEqual([
      { kind: "Facebook", url: "https://www.facebook.com/MoonDragonGames" },
      { kind: "Yelp", url: "yelp.com/biz/moon-dragon" },
    ]);
  });
  it("reads old free text and guesses the site", () => {
    expect(parseSocials("instagram.com/barclays, https://m.facebook.com/b tiktok.com/@b example.com")).toEqual([
      { kind: "Instagram", url: "instagram.com/barclays" },
      { kind: "Facebook", url: "m.facebook.com/b" },
      { kind: "TikTok", url: "tiktok.com/@b" },
      { kind: "Other", url: "example.com" },
    ]);
  });
  it("labels links by site", () => {
    expect(socialLinks("Yelp: yelp.com/biz/x\nOther: www.example.com/")).toEqual([
      { label: "Yelp", href: "https://yelp.com/biz/x" },
      { label: "example.com", href: "https://www.example.com/" },
    ]);
  });
});
