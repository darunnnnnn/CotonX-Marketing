import { describe, expect, it } from "vitest";
import {
  buildOutgoing,
  clickUrl,
  escapeHtml,
  isSafeLinkTarget,
  openPixelUrl,
  textToHtml,
  unsubscribeUrl,
} from "./message";

const TRACK = "https://project.supabase.co/functions/v1/broadcast-track";
const RECIPIENT = "4f1c6d2e-77aa-4a1b-9c0e-2b8d9f0a1234";

const tracking = (overrides: Partial<{ trackOpens: boolean; trackClicks: boolean }> = {}) => ({
  baseUrl: TRACK,
  recipientId: RECIPIENT,
  trackOpens: true,
  trackClicks: true,
  ...overrides,
});

describe("escapeHtml", () => {
  it("neutralises every character that could change the markup", () => {
    expect(escapeHtml(`<b>&"'`)).toBe("&lt;b&gt;&amp;&quot;&#39;");
  });
});

describe("isSafeLinkTarget", () => {
  it("accepts http and https", () => {
    expect(isSafeLinkTarget("http://cotonex.com")).toBe(true);
    expect(isSafeLinkTarget("https://cotonex.com/range")).toBe(true);
  });

  it("refuses the schemes that turn a redirect into an attack", () => {
    /* Without this the click endpoint is an open redirect that can launch
       script from a URL that looks like ours. */
    expect(isSafeLinkTarget("javascript:alert(1)")).toBe(false);
    expect(isSafeLinkTarget("data:text/html;base64,PHNjcmlwdD4=")).toBe(false);
    expect(isSafeLinkTarget("file:///etc/passwd")).toBe(false);
    expect(isSafeLinkTarget("not a url at all")).toBe(false);
    expect(isSafeLinkTarget("")).toBe(false);
  });
});

describe("textToHtml", () => {
  it("makes a paragraph per blank line and a break inside one", () => {
    const html = textToHtml("Hello there,\nsecond line\n\nNew paragraph.");
    expect(html).toBe("<p>Hello there,<br />second line</p>\n<p>New paragraph.</p>");
  });

  it("escapes the body before anything else happens to it", () => {
    /* A buyer's company name with an ampersand is ordinary, and would
       otherwise produce broken markup in every inbox. */
    const html = textToHtml("Dear <Smith & Co>");
    expect(html).toContain("&lt;Smith &amp; Co&gt;");
    expect(html).not.toContain("<Smith");
  });

  it("turns a bare URL into a link", () => {
    const html = textToHtml("See https://cotonex.com/range for details");
    expect(html).toContain('<a href="https://cotonex.com/range"');
    expect(html).toContain('rel="noreferrer noopener"');
  });

  it("does not link a javascript: URL even though it looks like one", () => {
    const html = textToHtml("javascript:alert(1)");
    expect(html).not.toContain("<a ");
  });

  it("rewrites links through the click endpoint when clicks are tracked", () => {
    const html = textToHtml("Our range: https://cotonex.com/range", tracking());
    expect(html).toContain(`${TRACK}/click/${RECIPIENT}`);
    /* The reader still sees the real address, only the href changes. */
    expect(html).toContain(">https://cotonex.com/range</a>");
  });

  it("leaves the href alone when clicks are not tracked", () => {
    const html = textToHtml("Our range: https://cotonex.com/range", tracking({ trackClicks: false }));
    expect(html).toContain('href="https://cotonex.com/range"');
    expect(html).not.toContain("/click/");
  });

  it("keeps a query string intact through escaping and rewriting", () => {
    /* The escaping turns & into &amp;; if that is not undone before the URL
       is used as a target, the link arrives at the wrong address. */
    const html = textToHtml("https://cotonex.com/r?a=1&b=2", tracking());
    const href = html.match(/href="([^"]+)"/)?.[1] ?? "";
    const target = new URL(href.replace(/&amp;/g, "&")).searchParams.get("u");
    expect(target).toBe("https://cotonex.com/r?a=1&b=2");
  });

  it("drops trailing punctuation from neither the link nor the sentence", () => {
    const html = textToHtml("Visit https://cotonex.com/range.");
    /* The pattern stops at characters that cannot be in a URL, so the full
       stop stays in the sentence rather than in the address. */
    expect(html).toContain("<p>Visit <a ");
    expect(html.endsWith("</p>")).toBe(true);
  });
});

describe("tracking URLs", () => {
  it("builds endpoints under one base, with the recipient in the path", () => {
    expect(openPixelUrl(TRACK, RECIPIENT)).toBe(`${TRACK}/open/${RECIPIENT}.gif`);
    expect(unsubscribeUrl(TRACK, RECIPIENT)).toBe(`${TRACK}/unsubscribe/${RECIPIENT}`);
  });

  it("encodes the click target so its own query cannot leak into ours", () => {
    const url = clickUrl(TRACK, RECIPIENT, "https://x.com/a?b=1&c=2");
    expect(url).toContain("u=https%3A%2F%2Fx.com%2Fa%3Fb%3D1%26c%3D2");
    expect(new URL(url).searchParams.get("u")).toBe("https://x.com/a?b=1&c=2");
  });

  it("does not double a slash when the base has a trailing one", () => {
    expect(unsubscribeUrl(`${TRACK}/`, RECIPIENT)).toBe(`${TRACK}/unsubscribe/${RECIPIENT}`);
  });
});

describe("buildOutgoing", () => {
  const options = (overrides: Partial<Parameters<typeof buildOutgoing>[0]> = {}) =>
    buildOutgoing({
      subject: "Spring organic range",
      body: "Hi Aylin,\n\nOur new GOTS range is ready. https://cotonex.com/range",
      preheader: "Certified organic, ready to ship",
      senderName: "Cotonex Sourcing",
      senderAddress: "sales@cotonex.com",
      senderLocation: "Tiruppur, Tamil Nadu, India",
      tracking: tracking(),
      ...overrides,
    });

  it("produces both bodies", () => {
    const message = options();
    expect(message.text).toContain("Our new GOTS range is ready.");
    expect(message.html).toContain("<p>Hi Aylin,</p>");
  });

  it("puts an unsubscribe link in the text part as well as the HTML", () => {
    /* A reader with HTML switched off still has to be able to leave. */
    const message = options();
    expect(message.text).toContain(unsubscribeUrl(TRACK, RECIPIENT));
    expect(message.html).toContain(unsubscribeUrl(TRACK, RECIPIENT));
  });

  it("asks mail clients to show their own unsubscribe button", () => {
    const message = options();
    expect(message.headers["List-Unsubscribe"]).toContain(unsubscribeUrl(TRACK, RECIPIENT));
    expect(message.headers["List-Unsubscribe"]).toContain("mailto:sales@cotonex.com");
    expect(message.headers["List-Unsubscribe-Post"]).toBe("List-Unsubscribe=One-Click");
  });

  it("declares itself bulk rather than hiding it", () => {
    expect(options().headers["Precedence"]).toBe("bulk");
  });

  it("identifies the sender in the footer", () => {
    const message = options();
    expect(message.text).toContain("Cotonex Sourcing · sales@cotonex.com");
    expect(message.text).toContain("Tiruppur, Tamil Nadu, India");
    expect(message.html).toContain("Tiruppur, Tamil Nadu, India");
  });

  it("includes the open pixel only when opens are tracked", () => {
    expect(options().html).toContain(openPixelUrl(TRACK, RECIPIENT));
    expect(options({ tracking: tracking({ trackOpens: false }) }).html).not.toContain("/open/");
  });

  it("puts the pixel after the unsubscribe link, so clipping cannot hide the opt-out", () => {
    /* Mail clients clip long messages. Whatever survives has to include the
       way out. */
    const html = options().html;
    expect(html.indexOf("/unsubscribe/")).toBeLessThan(html.indexOf("/open/"));
  });

  it("hides the preheader from the body while leaving it for the inbox list", () => {
    const html = options().html;
    expect(html).toContain("Certified organic, ready to ship");
    expect(html).toContain("display:none");
  });

  it("still sends, without tracking or an unsubscribe link, when no tracking is configured", () => {
    /* This is the seed-data and local-development case. It must degrade to a
       plain message rather than to a broken one with half a URL in it. */
    const message = buildOutgoing({
      subject: "Hello",
      body: "A short note.",
      senderName: "Cotonex",
      senderAddress: "sales@cotonex.com",
    });
    expect(message.html).not.toContain("undefined");
    expect(message.text).not.toContain("undefined");
    expect(message.headers["List-Unsubscribe"]).toBeUndefined();
    expect(message.html).toContain("A short note.");
  });

  it("escapes a subject used in the HTML title", () => {
    const message = options({ subject: 'Range <script>alert("x")</script>' });
    expect(message.html).not.toContain("<script>");
    expect(message.html).toContain("&lt;script&gt;");
  });
});
