import { describe, expect, it } from "vitest";
import { emailAddressOf, replySearchQuery, replyTaskTitle, stripQuoted } from "./replies";
import { chunk } from "./importer";

describe("replies", () => {
  it("reads the address out of a From header", () => {
    expect(emailAddressOf('"Sam Lee" <Sam@Shop.com>')).toBe("sam@shop.com");
    expect(emailAddressOf("owner@cafe.co")).toBe("owner@cafe.co");
    expect(emailAddressOf("Mailer Daemon")).toBeNull();
  });

  it("builds one Gmail search for several leads", () => {
    const q = replySearchQuery(["A@x.com", "a@x.com", "bad address", "b@y.com"], new Date("2026-12-05T00:00:00Z"));
    expect(q).toBe("from:(a@x.com OR b@y.com) after:1796428800 -in:sent -in:drafts -in:chats");
  });

  it("titles the reply task after the business", () => {
    expect(replyTaskTitle("  Sam's Cafe ")).toBe("Reply to Sam's Cafe");
    expect(replyTaskTitle("x".repeat(300)).length).toBe(200);
  });

  it("chunks lists", () => {
    expect(chunk([1, 2, 3, 4, 5], 2)).toEqual([[1, 2], [3, 4], [5]]);
  });

  it("keeps only the new part of a reply", () => {
    const body = "Sounds good, call me Tuesday.\n\nThanks,\nSam\n\nOn Fri, Dec 4, 2026 at 9:00 AM Tegan Rogers <tegan@evergreendigitalco.com> wrote:\n> Hi Sam,\n> Following up";
    expect(stripQuoted(body)).toBe("Sounds good, call me Tuesday.\n\nThanks,\nSam");
    expect(stripQuoted("Yes!\n\n-----Original Message-----\nFrom: Tegan")).toBe("Yes!");
  });
});
