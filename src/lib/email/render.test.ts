import { describe, expect, it } from "vitest";
import {
  createBlock,
  defaultTheme,
  duplicateBlock,
  emptyDocument,
  findBlock,
  insertBlock,
  locate,
  moveBlock,
  removeBlock,
  replaceBlock,
} from "./blocks";
import type { Block, EmailDocument, ParagraphBlock } from "./blocks";
import { documentLinks, documentText, renderDocument } from "./render";
import { HEADER_TEMPLATES, STARTER_TEMPLATES } from "./templates";
import { buildOutgoing } from "../sending/message";

const theme = defaultTheme();

const doc = (blocks: Block[]): EmailDocument => ({ version: 1, theme, blocks });

const para = (over: Partial<ParagraphBlock> = {}): Block => {
  const block = createBlock("paragraph", theme);
  return { ...block, ...over } as Block;
};

describe("rendering blocks", () => {
  it("escapes text that came from a buyer record", () => {
    const html = renderDocument(doc([para({ text: "Hi {{company_name}}" })]), {
      values: { company_name: "Smith & Sons <Textiles>" },
    }).content;

    expect(html).toContain("Smith &amp; Sons &lt;Textiles&gt;");
    expect(html).not.toContain("<Textiles>");
  });

  it("leaves merge tags visible when no values are supplied, for the builder", () => {
    const html = renderDocument(doc([para({ text: "Hi {{first_name}}" })])).content;
    expect(html).toContain("{{first_name}}");
  });

  it("refuses a javascript: href rather than shipping it", () => {
    const button = createBlock("button", theme);
    const html = renderDocument(
      doc([{ ...button, href: "javascript:alert(1)" } as Block]),
    ).content;

    expect(html).not.toContain("javascript:");
    expect(html).toContain('href="#"');
  });

  it("routes links through the click tracker when tracking is on", () => {
    const button = createBlock("button", theme);
    const html = renderDocument(doc([{ ...button, href: "https://cotonex.com" } as Block]), {
      tracking: {
        baseUrl: "https://x.example/track",
        recipientId: "r-1",
        trackOpens: true,
        trackClicks: true,
      },
    }).content;

    expect(html).toContain("https://x.example/track/click/r-1?u=https%3A%2F%2Fcotonex.com");
  });

  it("leaves links alone when click tracking is off", () => {
    const button = createBlock("button", theme);
    const html = renderDocument(doc([{ ...button, href: "https://cotonex.com" } as Block]), {
      tracking: {
        baseUrl: "https://x.example/track",
        recipientId: "r-1",
        trackOpens: true,
        trackClicks: false,
      },
    }).content;

    expect(html).toContain('href="https://cotonex.com"');
  });

  it("uses tables rather than flexbox, because Outlook renders through Word", () => {
    const html = renderDocument(STARTER_TEMPLATES[1].build()).content;
    expect(html).toContain("<table");
    expect(html).not.toContain("display:flex");
    expect(html).not.toContain("display:grid");
  });

  it("writes the dark palette inline when previewing dark", () => {
    const html = renderDocument(
      doc([para({ color: "#111111", darkColor: "#eeeeee" })]),
      { mode: "dark" },
    ).content;

    expect(html).toContain("#eeeeee");
    expect(html).not.toContain("color:#111111");
  });

  it("keeps dark mode as an override in the stylesheet when sending", () => {
    const rendered = renderDocument(doc([para({ color: "#111111", darkColor: "#eeeeee" })]));

    expect(rendered.content).toContain("color:#111111");
    expect(rendered.styles).toContain("prefers-color-scheme: dark");
    expect(rendered.styles).toContain("#eeeeee");
  });

  it("stacks two columns on a phone", () => {
    const container = createBlock("container", theme);
    const rendered = renderDocument(
      doc([{ ...container, columns: 2, children: [[para()], [para()]] } as Block]),
    );

    expect(rendered.content).toContain('class="col"');
    expect(rendered.styles).toContain("max-width:600px");
    expect(rendered.styles).toContain("width:100% !important");
  });

  it("shows a visible placeholder for an image nobody has set, in the editor", () => {
    const html = renderDocument(doc([createBlock("image", theme)]), { editing: true }).content;
    expect(html).toContain("not set yet");
  });

  it("keeps a product card's title readable in dark mode", () => {
    const card = { ...createBlock("product", theme), title: "Towels", titleColor: "#111111" } as Block;
    const sent = renderDocument(doc([card]));
    expect(sent.styles).toContain(`.pt-${card.id} { color:${theme.darkTextColor} !important; }`);

    const preview = renderDocument(doc([card]), { mode: "dark" }).content;
    expect(preview).not.toContain("color:#111111");
  });

  it("never sends that placeholder to a buyer", () => {
    const html = renderDocument(
      doc([createBlock("image", theme), createBlock("logo", theme), createBlock("product", theme)]),
    ).content;
    expect(html).not.toContain("not set yet");
  });

  it("prints the timer's deadline rather than pretending to count down", () => {
    const timer = createBlock("timer", theme);
    const html = renderDocument(
      doc([{ ...timer, deadline: "2027-03-01T00:00:00.000Z", label: "Offer ends" } as Block]),
    ).content;

    expect(html).toContain("Offer ends");
    expect(html).toContain("1 March 2027");
    expect(html).not.toContain("<script");
  });

  it("never emits a script tag, whatever the block", () => {
    const blocks = STARTER_TEMPLATES.flatMap((template) => template.build().blocks);
    const html = renderDocument(doc(blocks)).content;
    expect(html).not.toContain("<script");
  });

  it("says so rather than rendering nothing for an empty document", () => {
    expect(renderDocument(emptyDocument()).content).toContain("no content yet");
  });
});

describe("the plain-text part", () => {
  it("is generated from the same tree, with merge values filled", () => {
    const button = createBlock("button", theme);
    const rendered = renderDocument(
      doc([
        para({ text: "Hi {{first_name}}," }),
        { ...button, label: "Plan your visit", href: "https://cotonex.com" } as Block,
      ]),
      { values: { first_name: "Aylin" } },
    );

    expect(rendered.text).toContain("Hi Aylin,");
    expect(rendered.text).toContain("Plan your visit: https://cotonex.com");
  });

  it("reaches inside containers", () => {
    const container = createBlock("container", theme);
    const rendered = renderDocument(
      doc([
        {
          ...container,
          columns: 2,
          children: [[para({ text: "Left side" })], [para({ text: "Right side" })]],
        } as Block,
      ]),
    );

    expect(rendered.text).toContain("Left side");
    expect(rendered.text).toContain("Right side");
  });
});

describe("collecting links and text", () => {
  it("finds hrefs across every block kind, containers included", () => {
    const button = createBlock("button", theme);
    const container = createBlock("container", theme);

    const links = documentLinks(
      doc([
        {
          ...container,
          children: [[{ ...button, href: "https://a.example" } as Block]],
        } as Block,
        para({ text: "See https://b.example for details" }),
      ]),
    );

    expect(links.sort()).toEqual(["https://a.example", "https://b.example"]);
  });

  it("gathers every piece of text a merge tag could hide in", () => {
    const headlineBlock = createBlock("headline", theme);
    const found = documentText(
      doc([{ ...headlineBlock, text: "For {{company_name}}" } as Block]),
    );

    expect(found).toContain("{{company_name}}");
  });
});

describe("the block tree", () => {
  it("moves a block down one place without it landing where it started", () => {
    const a = para({ text: "A" });
    const b = para({ text: "B" });
    const c = para({ text: "C" });

    const moved = moveBlock([a, b, c], a.id, { column: 0, index: 2 });

    expect(moved.map((block) => (block as ParagraphBlock).text)).toEqual(["B", "A", "C"]);
  });

  it("moves a block into a container column", () => {
    const container = createBlock("container", theme);
    const loose = para({ text: "moved" });

    const moved = moveBlock([container, loose], loose.id, {
      columnOf: container.id,
      column: 0,
      index: 0,
    });

    expect(moved).toHaveLength(1);
    expect(findBlock(moved, loose.id)).toBeDefined();
    expect(locate(moved, loose.id)).toMatchObject({ columnOf: container.id, column: 0 });
  });

  it("refuses to drop a container inside itself", () => {
    const inner = createBlock("container", theme);
    const outer = { ...createBlock("container", theme), children: [[inner]] } as Block;

    const moved = moveBlock([outer], outer.id, { columnOf: inner.id, column: 0, index: 0 });

    expect(moved).toEqual([outer]);
  });

  it("finds, replaces and removes inside a container", () => {
    const child = para({ text: "child" });
    const container = { ...createBlock("container", theme), children: [[child]] } as Block;

    expect(findBlock([container], child.id)).toBeDefined();

    const replaced = replaceBlock([container], child.id, para({ text: "swapped" }) as Block);
    expect(documentText(doc(replaced))).toContain("swapped");

    expect(findBlock(removeBlock([container], child.id), child.id)).toBeUndefined();
  });

  it("gives a duplicated subtree entirely fresh ids", () => {
    const child = para();
    const container = { ...createBlock("container", theme), children: [[child]] } as Block;
    const copy = duplicateBlock(container);

    expect(copy.id).not.toBe(container.id);
    expect(findBlock([copy], child.id)).toBeUndefined();
  });

  it("appends when the index is past the end", () => {
    const a = para({ text: "A" });
    const next = insertBlock([a], para({ text: "B" }) as Block, { column: 0, index: 99 });
    expect((next[1] as ParagraphBlock).text).toBe("B");
  });
});

describe("templates", () => {
  it("gives every insert its own block ids", () => {
    const first = HEADER_TEMPLATES[0].build(theme);
    const second = HEADER_TEMPLATES[0].build(theme);
    expect(first[0].id).not.toBe(second[0].id);
  });

  it("renders every header template without throwing", () => {
    for (const template of HEADER_TEMPLATES) {
      expect(renderDocument(doc(template.build(theme))).content).toContain("<table");
    }
  });

  it("renders every starter without throwing", () => {
    for (const template of STARTER_TEMPLATES) {
      expect(() => renderDocument(template.build())).not.toThrow();
    }
  });
});

describe("assembling the message", () => {
  it("keeps the unsubscribe link and the pixel on a designed email", () => {
    const rendered = renderDocument(STARTER_TEMPLATES[1].build());

    const message = buildOutgoing({
      subject: "Hello",
      body: rendered.text,
      design: { content: rendered.content, styles: rendered.styles },
      senderName: "Cotonex",
      senderAddress: "sales@cotonex.com",
      tracking: {
        baseUrl: "https://x.example/track",
        recipientId: "r-1",
        trackOpens: true,
        trackClicks: true,
      },
    });

    expect(message.html).toContain("https://x.example/track/unsubscribe/r-1");
    expect(message.html).toContain("https://x.example/track/open/r-1.gif");
    expect(message.headers["List-Unsubscribe"]).toContain("/unsubscribe/r-1");
    expect(message.text).toContain("To stop receiving these messages");
  });

  it("puts the design's dark-mode rules in the head", () => {
    const rendered = renderDocument(doc([para({ darkColor: "#eeeeee" })]));

    const message = buildOutgoing({
      subject: "Hello",
      body: rendered.text,
      design: { content: rendered.content, styles: rendered.styles },
      senderName: "Cotonex",
      senderAddress: "sales@cotonex.com",
    });

    expect(message.html).toContain("<style>");
    expect(message.html).toContain("prefers-color-scheme: dark");
    expect(message.html).toContain('content="light dark"');
  });

  it("still builds a plain letter when there is no design", () => {
    const message = buildOutgoing({
      subject: "Hello",
      body: "Hi there",
      senderName: "Cotonex",
      senderAddress: "sales@cotonex.com",
    });

    expect(message.html).toContain("<p>Hi there</p>");
    expect(message.html).not.toContain("<style>");
  });
});
