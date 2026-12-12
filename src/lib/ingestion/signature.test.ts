import { describe, expect, it } from "vitest";
import { parseSignature } from "./signature.ts";

/** A body with a sign-off, so the parser finds the block the way it would in
    real mail rather than falling back to the last few lines. */
const block = (...lines: string[]) =>
  parseSignature(["Please find our requirement attached.", "", "Thanks and regards,", ...lines].join("\n"));

describe("website", () => {
  it("takes the company site from a signature that writes it without a scheme", () => {
    expect(block("Hans Müller", "Textilhaus GmbH", "www.textilhaus.de").website)
      .toBe("www.textilhaus.de");
  });

  it("takes a full URL too, and trims the sentence punctuation after it", () => {
    expect(block("Visit https://casabella.it/shop.").website).toBe("https://casabella.it/shop");
  });

  it("never mistakes an email address for a website", () => {
    expect(block("hans@textilhaus.de").website).toBeUndefined();
  });

  it("does not take a social profile as the company site", () => {
    /* A buyer's LinkedIn is not their company's website, and the requirement
       asks for the latter by name. */
    expect(block("www.linkedin.com/in/hansmueller").website).toBeUndefined();
    expect(block("https://wa.me/4915112345678").website).toBeUndefined();
  });

  it("prefers the company site when both appear", () => {
    expect(block("www.textilhaus.de", "www.linkedin.com/in/hans").website)
      .toBe("www.textilhaus.de");
  });

  it("leaves it undefined when the signature has no site", () => {
    expect(block("Hans Müller", "Textilhaus GmbH", "Tel: +49 30 123456").website)
      .toBeUndefined();
  });
});

describe("the fields it already read, still read", () => {
  it("pulls a name, a buying title, a company and an international phone", () => {
    const found = block(
      "Hans Müller",
      "Purchasing Manager",
      "Textilhaus GmbH",
      "Tel: +49 30 1234567",
      "www.textilhaus.de",
    );

    expect(found.name).toBe("Hans Müller");
    expect(found.designation).toBe("Purchasing Manager");
    expect(found.company).toBe("Textilhaus GmbH");
    expect(found.phone).toBe("+49 30 1234567");
    expect(found.website).toBe("www.textilhaus.de");
  });

  it("returns nothing at all for a body with no signature", () => {
    expect(parseSignature("ok")).toEqual({});
  });
});
