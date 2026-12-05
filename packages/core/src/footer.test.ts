import { describe, expect, it } from "vitest";
import { DEFAULT_EMAIL_FOOTER, FOOTER_ADDRESS_PLACEHOLDER, withFooter } from "./messages";

describe("email footer", () => {
  it("adds the footer under the body with merge fields filled", () => {
    expect(withFooter("Hi Sam,\nThanks!\n\n", "Reply STOP to opt out.\n{{company}}, 1 Main St", { company: "Evergreen Digital" })).toBe(
      "Hi Sam,\nThanks!\n\nReply STOP to opt out.\nEvergreen Digital, 1 Main St",
    );
  });
  it("leaves the body alone with no footer", () => {
    expect(withFooter("Hi", "  ", {})).toBe("Hi");
    expect(withFooter("Hi", null, {})).toBe("Hi");
  });
  it("starts with an address placeholder to replace", () => {
    expect(DEFAULT_EMAIL_FOOTER).toContain(FOOTER_ADDRESS_PLACEHOLDER);
  });
});
