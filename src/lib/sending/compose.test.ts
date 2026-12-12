import { describe, expect, it } from "vitest";
import { composeMessage } from "./compose";
import { asDocument, createBlock, defaultTheme } from "../email/blocks";
import type { Block } from "../email/blocks";
import { STARTER_TEMPLATES } from "../email/templates";

const theme = defaultTheme();

const contact = {
  name: "Aylin Demir",
  email: "aylin@demirtekstil.com",
  designation: "Head of Sourcing",
  roleCategory: "sourcing",
};

const company = { name: "Demir Tekstil", country: "Turkey", countryCode: "TR" };

const base = {
  contact,
  company,
  senderName: "Cotonex Sourcing",
  senderAddress: "sales@cotonex.com",
};

describe("composing one message", () => {
  it("falls back to the plain letter when there is no design", () => {
    const message = composeMessage({
      ...base,
      broadcast: { subject: "Hello {{first_name}}", body: "Hi {{first_name}}," },
    });

    expect(message.subject).toBe("Hello Aylin");
    expect(message.html).toContain("<p>Hi Aylin,</p>");
    expect(message.text).toContain("Hi Aylin,");
  });

  it("renders the blocks and fills merge fields inside them", () => {
    const headline = { ...createBlock("headline", theme), text: "For {{company_name}}" } as Block;

    const message = composeMessage({
      ...base,
      broadcast: {
        subject: "s",
        body: "ignored once a design exists",
        design: { version: 1, theme, blocks: [headline] },
      },
    });

    expect(message.html).toContain("For Demir Tekstil");
    expect(message.text).toContain("For Demir Tekstil");
    expect(message.html).not.toContain("ignored once a design exists");
  });

  it("keeps the unsubscribe route on a designed message", () => {
    const message = composeMessage({
      ...base,
      broadcast: { subject: "s", body: "b", design: STARTER_TEMPLATES[1].build() },
      tracking: {
        baseUrl: "https://x.example/t",
        recipientId: "r-9",
        trackOpens: true,
        trackClicks: true,
      },
    });

    expect(message.html).toContain("/unsubscribe/r-9");
    expect(message.headers["List-Unsubscribe"]).toContain("/unsubscribe/r-9");
  });

  it("sends the letter rather than nothing when the stored design is corrupt", () => {
    const message = composeMessage({
      ...base,
      broadcast: { subject: "s", body: "The letter still goes.", design: "not a document" },
    });

    expect(message.html).toContain("The letter still goes.");
  });
});

describe("reading a stored design", () => {
  it("rejects anything that is not a document", () => {
    expect(asDocument(null)).toBeUndefined();
    expect(asDocument("x")).toBeUndefined();
    expect(asDocument([])).toBeUndefined();
    expect(asDocument({})).toBeUndefined();
    expect(asDocument({ blocks: "no" })).toBeUndefined();
  });

  it("accepts an empty document", () => {
    expect(asDocument({ version: 1, blocks: [] })?.blocks).toEqual([]);
  });

  it("fills in fields an older build never wrote", () => {
    const parsed = asDocument({
      version: 1,
      blocks: [{ id: "b1", kind: "paragraph", text: "Hello" }],
    });

    const block = parsed?.blocks[0];
    expect(block?.style.border.width).toBe(0);
    expect(block?.style.visibility).toBe("all");
    expect(block?.style.padding.top).toBeTypeOf("number");
  });

  it("drops a block kind this build does not know, and keeps the rest", () => {
    const parsed = asDocument({
      version: 1,
      blocks: [
        { id: "b1", kind: "paragraph", text: "Kept" },
        { id: "b2", kind: "carousel-from-the-future", items: [] },
      ],
    });

    expect(parsed?.blocks).toHaveLength(1);
    expect(parsed?.blocks[0].id).toBe("b1");
  });

  it("treats a document whose every block is unreadable as no design", () => {
    expect(asDocument({ version: 1, blocks: [{ id: "x", kind: "nope" }] })).toBeUndefined();
  });

  it("repairs a container whose children are missing", () => {
    const parsed = asDocument({
      version: 1,
      blocks: [{ id: "c1", kind: "container", columns: 2 }],
    });

    const block = parsed?.blocks[0];
    expect(block?.kind).toBe("container");
    if (block?.kind === "container") expect(Array.isArray(block.children)).toBe(true);
  });

  it("survives a round trip through JSON", () => {
    const original = STARTER_TEMPLATES[1].build();
    const parsed = asDocument(JSON.parse(JSON.stringify(original)));

    expect(parsed?.blocks).toHaveLength(original.blocks.length);
    expect(parsed?.theme.contentWidth).toBe(original.theme.contentWidth);
  });
});
