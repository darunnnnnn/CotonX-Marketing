import { describe, expect, it } from "vitest";
import { createBlock, defaultTheme, walk } from "./blocks";
import type { Block, EmailDocument } from "./blocks";
import { cleanHtml, htmlLinks, htmlToText, importHtml } from "./html";
import { documentLinks, renderDocument } from "./render";
import { asStarter, documentFromHtml } from "./templateLibrary";
import type { SavedTemplate } from "./templateLibrary";

const clean = (html: string) => cleanHtml(html).html;

const htmlDoc = (html: string, css = ""): EmailDocument => ({
  version: 1,
  theme: defaultTheme(),
  blocks: [{ ...createBlock("html"), html, css } as Block],
});

describe("cleaning someone else's HTML", () => {
  it("keeps ordinary email markup as written", () => {
    const source =
      '<table width="600" cellpadding="0"><tr><td style="color:#333;padding:10px">' +
      '<a href="https://cotonex.com">Hi</a> <img src="https://x.example/a.png" alt="A"></td></tr></table>';
    expect(clean(source)).toBe(source.replace("<img", "<img"));
  });

  it("removes scripts with their contents, whatever the case", () => {
    const out = clean('<p>ok</p><SCRIPT type="text/javascript">alert(1)</script><p>after</p>');
    expect(out).toBe("<p>ok</p><p>after</p>");
  });

  it("removes event handlers", () => {
    const out = clean('<img src="https://x.example/a.png" onerror="alert(1)" ONLOAD=alert(2)>');
    expect(out).not.toMatch(/onerror|onload|alert/i);
    expect(out).toContain('src="https://x.example/a.png"');
  });

  it("turns javascript: links into #, including disguised ones", () => {
    for (const href of [
      "javascript:alert(1)",
      " JaVaScRiPt:alert(1)",
      "java&#x09;script:alert(1)",
      "&#106;avascript:alert(1)",
      "javascript&colon;alert(1)",
      "vbscript:msgbox(1)",
      "data:text/html;base64,PHNjcmlwdD4=",
    ]) {
      expect(clean(`<a href="${href}">x</a>`)).toBe('<a href="#">x</a>');
    }
  });

  it("keeps mailto, tel and inline images", () => {
    expect(clean('<a href="mailto:a@b.com">m</a>')).toContain('href="mailto:a@b.com"');
    expect(clean('<a href="tel:+911234">t</a>')).toContain('href="tel:+911234"');
    expect(clean('<img src="data:image/png;base64,AAAA">')).toContain("data:image/png");
  });

  it("drops iframes, objects, svg and forms", () => {
    const out = clean(
      '<iframe src="https://evil.example"></iframe><object data="x"></object>' +
        '<svg><script>alert(1)</script></svg><form action="https://evil.example"><input name="pw">Name</form>',
    );
    expect(out).toBe("Name");
  });

  it("escapes a `<` it can't read as a complete tag rather than passing it on", () => {
    expect(clean("1 < 2 and <img src=x onerror=alert(1)")).toBe("1 &lt; 2 and &lt;img src=x onerror=alert(1)");
  });

  it("strips executing CSS from style attributes and sheets", () => {
    const out = cleanHtml(
      '<div style="width:expression(alert(1));background:url(javascript:alert(1))">x</div>' +
        "<style>@import url(https://evil.example/x.css); .a{behavior:url(x.htc)} </style>",
    );
    expect(out.html).not.toMatch(/expression\(|javascript:/i);
    expect(out.css).not.toMatch(/@import/i);
    expect(out.css).not.toMatch(/(^|[^-\w])behavior\s*:/i);
  });

  it("lifts <style> blocks out and returns them separately", () => {
    const out = cleanHtml("<html><head><style>.btn{color:red}</style></head><body><p class=\"btn\">Hi</p></body></html>");
    expect(out.html).toBe('<p class="btn">Hi</p>');
    expect(out.css).toContain(".btn{color:red}");
  });

  it("can't be broken out of a style sheet", () => {
    const out = cleanHtml("<style>a{}</style ><script>alert(1)</script><style>b{}</style>");
    expect(out.html).not.toContain("script");
  });

  it("keeps Outlook conditional comments", () => {
    const source = "<!--[if mso]><table><tr><td><![endif]--><p>x</p>";
    expect(clean(source)).toBe(source);
  });

  it("stays fast on hostile input", () => {
    const hostile = "<div " + "a".repeat(50_000) + " " + '"'.repeat(10_000);
    const started = performance.now();
    clean(hostile);
    expect(performance.now() - started).toBeLessThan(500);
  });
});

describe("a Custom HTML block", () => {
  it("fills merge tags, escaping the values", () => {
    const html = renderDocument(htmlDoc("<p>Hi {{first_name}}</p>"), {
      values: { first_name: "<b>Sofia</b>" },
    }).content;
    expect(html).toContain("Hi &lt;b&gt;Sofia&lt;/b&gt;");
  });

  it("checks a URL that arrives through a merge tag", () => {
    const html = renderDocument(htmlDoc('<a href="{{website}}">site</a>'), {
      values: { website: "javascript:alert(1)" },
    }).content;
    expect(html).toContain('href="#"');
  });

  it("tracks clicks on its links", () => {
    const html = renderDocument(htmlDoc('<a href="https://cotonex.com/?a=1&amp;b=2">Go</a>'), {
      tracking: { baseUrl: "https://t.example", recipientId: "r1", trackOpens: false, trackClicks: true },
    }).content;
    expect(html).toContain("https://t.example");
    expect(html).not.toContain('href="https://cotonex.com');
  });

  it("puts its stylesheet in the head", () => {
    const rendered = renderDocument(htmlDoc("<style>.x{color:red}</style><p class=x>Hi</p>", ".y{color:blue}"));
    expect(rendered.styles).toContain(".x{color:red}");
    expect(rendered.styles).toContain(".y{color:blue}");
    expect(rendered.content).not.toContain("<style");
  });

  it("gives a readable plain-text part", () => {
    const { text } = renderDocument(
      htmlDoc('<h1>Hello&nbsp;there</h1><p>Visit <a href="https://cotonex.com">our site</a></p><style>p{}</style>'),
    );
    expect(text).toContain("Hello there");
    expect(text).toContain("our site (https://cotonex.com)");
    expect(text).not.toContain("<");
  });

  it("reports its links", () => {
    expect(documentLinks(htmlDoc('<a href="https://a.example/x?y=1&amp;z=2">a</a>'))).toEqual([
      "https://a.example/x?y=1&z=2",
    ]);
  });
});

describe("importing an exported email", () => {
  const exported = `<!DOCTYPE html><html><head><title>Heimtextil invite</title>
    <style>.btn{background:#e2601f}</style></head>
    <body bgcolor="#f1ece4"><table width="640" align="center"><tr><td>
    <img src="images/hero.jpg"><p>Hi *|FNAME|*</p><a href="https://x.example">Unsubscribe</a>
    <script>track()</script></td></tr></table></body></html>`;

  it("reads the page colour, width and title", () => {
    const imported = importHtml(exported);
    expect(imported.pageBackground).toBe("#f1ece4");
    expect(imported.contentWidth).toBe(640);
    expect(imported.title).toBe("Heimtextil invite");
  });

  it("warns about what won't survive", () => {
    const { warnings } = importHtml(exported);
    expect(warnings.join(" ")).toMatch(/Scripts/);
    expect(warnings.join(" ")).toMatch(/file path/);
    expect(warnings.join(" ")).toMatch(/\*\|FNAME\|\*/);
    expect(warnings.join(" ")).toMatch(/unsubscribe/i);
  });

  it("becomes a design that renders cleanly", () => {
    const document = documentFromHtml(importHtml(exported));
    expect(document.theme.contentWidth).toBe(640);
    const rendered = renderDocument(document);
    expect(rendered.content).toContain("Hi *|FNAME|*");
    expect(rendered.content).not.toContain("<script");
    expect(rendered.styles).toContain(".btn{background:#e2601f}");
  });

  it("lists web links only", () => {
    expect(htmlLinks('<a href="https://a.example">a</a><a href="mailto:x@y.z">m</a>')).toEqual(["https://a.example"]);
  });

  it("reads text out of HTML", () => {
    expect(htmlToText("<p>One</p><p>Two<br>Three</p>")).toBe("One\nTwo\nThree");
  });
});

describe("a saved template", () => {
  const saved: SavedTemplate = {
    id: "t1",
    name: "Mine",
    description: "",
    subject: "Hello",
    design: htmlDoc("<p>x</p>"),
    source: "imported",
    createdAt: "2026-12-07T00:00:00Z",
  };

  it("gives fresh block ids every time it is used", () => {
    const starter = asStarter(saved);
    const first = [...walk(starter.build().blocks)].map((block) => block.id);
    const second = [...walk(starter.build().blocks)].map((block) => block.id);
    expect(first.some((id) => second.includes(id))).toBe(false);
    expect(starter.subject).toBe("Hello");
    expect(starter.description).toMatch(/Uploaded/);
  });
});
