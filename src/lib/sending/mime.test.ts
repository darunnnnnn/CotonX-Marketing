import { describe, expect, it } from "vitest";
import { base64, base64Url, buildMimeMessage, encodeHeaderWord, formatAddress } from "./mime";

/* Decoded with the platform's own primitives rather than the implementation's
   helpers: a test that encodes and decodes with the same code would pass even
   if both halves were wrong in the same way. */
const decode = (value: string) =>
  new TextDecoder("utf-8", { fatal: true }).decode(
    Uint8Array.from(atob(value), (char) => char.charCodeAt(0)),
  );

/** Pulls one header out of a built message, undoing any folding. */
function header(message: string, name: string): string | undefined {
  const lines = message.split("\r\n");
  const index = lines.findIndex((line) => line.toLowerCase().startsWith(`${name.toLowerCase()}:`));
  if (index === -1) return undefined;

  let value = lines[index].slice(name.length + 1).trim();
  for (let next = index + 1; next < lines.length; next += 1) {
    if (!/^[ \t]/.test(lines[next])) break;
    value += lines[next].trim();
  }
  return value;
}

describe("base64", () => {
  it("round-trips plain ASCII", () => {
    expect(decode(base64("Hello buyer"))).toBe("Hello buyer");
  });

  it("round-trips text outside Latin-1, where btoa alone would throw", () => {
    const tamil = "வணக்கம், கோட்டனெக்ஸ்";
    expect(decode(base64(tamil))).toBe(tamil);
  });

  it("round-trips characters outside the basic plane", () => {
    expect(decode(base64("fabric 🧵 sourcing"))).toBe("fabric 🧵 sourcing");
  });

  it("handles input longer than one chunk of the encoder", () => {
    /* The implementation encodes in 8k slices; a string either side of that
       boundary is where an off-by-one would show. */
    const long = "ü".repeat(9000);
    expect(decode(base64(long))).toBe(long);
  });

  it("makes URL-safe output with no padding", () => {
    const value = base64Url("??>>??>>");
    expect(value).not.toMatch(/[+/=]/);
  });
});

describe("encodeHeaderWord", () => {
  it("leaves an ASCII subject exactly as written", () => {
    expect(encodeHeaderWord("Spring organic range")).toBe("Spring organic range");
  });

  it("encodes a subject with an umlaut", () => {
    const encoded = encodeHeaderWord("Frühjahr Baumwolle");
    expect(encoded).toMatch(/^=\?UTF-8\?B\?/);
    expect(decode(encoded.replace(/^=\?UTF-8\?B\?/, "").replace(/\?=$/, ""))).toBe(
      "Frühjahr Baumwolle",
    );
  });

  it("splits a long non-ASCII subject into several encoded words", () => {
    const subject = "ü".repeat(80);
    const encoded = encodeHeaderWord(subject);
    const words = encoded.split("\r\n ");
    expect(words.length).toBeGreaterThan(1);

    /* Each encoded word has to stay inside the 75-character limit, or a
       strict receiver rejects the header. */
    for (const word of words) expect(word.length).toBeLessThanOrEqual(75);

    const rejoined = words
      .map((word) => decode(word.replace(/^=\?UTF-8\?B\?/, "").replace(/\?=$/, "")))
      .join("");
    expect(rejoined).toBe(subject);
  });

  it("does not split a multi-byte character across two encoded words", () => {
    /* Splitting on bytes rather than characters would produce a word whose
       base64 decodes to half a character — mojibake in the subject line. */
    const subject = "🧵".repeat(40);
    const words = encodeHeaderWord(subject).split("\r\n ");
    const rejoined = words
      .map((word) => decode(word.replace(/^=\?UTF-8\?B\?/, "").replace(/\?=$/, "")))
      .join("");
    expect(rejoined).toBe(subject);
    expect(rejoined).not.toContain("�");
  });
});

describe("formatAddress", () => {
  it("is just the address when there is no name", () => {
    expect(formatAddress("buyer@example.de")).toBe("buyer@example.de");
  });

  it("quotes an ASCII display name", () => {
    expect(formatAddress("buyer@example.de", "Aylin Demir")).toBe(
      '"Aylin Demir" <buyer@example.de>',
    );
  });

  it("strips quotes out of a name rather than letting them end the address", () => {
    expect(formatAddress("buyer@example.de", 'Ayl"in')).toBe('"Aylin" <buyer@example.de>');
  });

  it("keeps a comma in a company name harmless", () => {
    /* An unquoted comma is an address separator: without the quoting this
       message would go to two addresses, one of them nonsense. */
    const formatted = formatAddress("po@moerkegaard.com", "Moerkegaard A/S, Sourcing");
    expect(formatted).toBe('"Moerkegaard A/S, Sourcing" <po@moerkegaard.com>');
  });

  it("encodes a non-ASCII name but never the address", () => {
    const formatted = formatAddress("stefanie@ibena.de", "Stefanie Jörcke");
    expect(formatted).toContain("<stefanie@ibena.de>");
    expect(formatted).toMatch(/^=\?UTF-8\?B\?/);
  });
});

describe("buildMimeMessage", () => {
  const message = () =>
    buildMimeMessage({
      from: "sales@cotonex.com",
      fromName: "Cotonex Sourcing",
      to: "buyer@example.de",
      toName: "Stefanie Jörcke",
      replyTo: "reyvanth@cotonex.com",
      subject: "Frühjahr range",
      text: "Hallo Stefanie,\n\nour new range is ready.",
      html: "<p>Hallo Stefanie,</p>",
      headers: { "List-Unsubscribe": "<https://example.com/u/1>" },
    });

  it("uses CRLF line endings throughout, as the standard requires", () => {
    const raw = message();
    expect(raw).toContain("\r\n");
    /* A bare newline anywhere would make some servers reject the message. */
    expect(raw.replace(/\r\n/g, "")).not.toContain("\n");
  });

  it("carries the headers a bulk message needs", () => {
    const raw = message();
    expect(header(raw, "From")).toBe('"Cotonex Sourcing" <sales@cotonex.com>');
    expect(header(raw, "Reply-To")).toBe("reyvanth@cotonex.com");
    expect(header(raw, "MIME-Version")).toBe("1.0");
    expect(header(raw, "List-Unsubscribe")).toBe("<https://example.com/u/1>");
    expect(header(raw, "Date")).toBeDefined();
  });

  it("encodes the subject and the recipient's name", () => {
    const raw = message();
    expect(header(raw, "Subject")).toMatch(/^=\?UTF-8\?B\?/);
    expect(header(raw, "To")).toContain("<buyer@example.de>");
  });

  it("sends both a text and an HTML part", () => {
    const raw = message();
    const boundary = header(raw, "Content-Type")?.match(/boundary="([^"]+)"/)?.[1];
    expect(boundary).toBeDefined();

    expect(raw).toContain('Content-Type: text/plain; charset="UTF-8"');
    expect(raw).toContain('Content-Type: text/html; charset="UTF-8"');
    /* Two part headers and one closing delimiter. */
    expect(raw.split(`--${boundary}`).length - 1).toBe(3);
    expect(raw.trimEnd().endsWith(`--${boundary}--`)).toBe(true);
  });

  it("preserves the bodies exactly through base64", () => {
    const raw = message();
    const parts = raw.split(/\r\n--[^\r\n]+\r\n/);

    const bodyOf = (part: string) =>
      decode(part.split("\r\n\r\n").slice(1).join("\r\n\r\n").replace(/\r\n/g, "").trim());

    expect(bodyOf(parts[1])).toBe("Hallo Stefanie,\n\nour new range is ready.");
    expect(bodyOf(parts[2]).startsWith("<p>Hallo Stefanie,</p>")).toBe(true);
  });

  it("wraps base64 bodies at the line length the standard allows", () => {
    const raw = buildMimeMessage({
      from: "sales@cotonex.com",
      to: "buyer@example.de",
      subject: "Long",
      text: "x".repeat(5000),
      html: "<p>short</p>",
    });

    for (const line of raw.split("\r\n")) {
      expect(line.length).toBeLessThanOrEqual(998); // the hard SMTP limit
    }
    /* And the body lines specifically are kept to 76. */
    const longest = Math.max(
      ...raw
        .split("\r\n")
        .filter((line) => /^[A-Za-z0-9+/=]+$/.test(line) && line.length > 20)
        .map((line) => line.length),
    );
    expect(longest).toBeLessThanOrEqual(76);
  });

  it("gives two messages different boundaries", () => {
    const first = buildMimeMessage({
      from: "a@cotonex.com",
      to: "one@example.com",
      subject: "s",
      text: "t",
      html: "<p>t</p>",
    });
    const second = buildMimeMessage({
      from: "a@cotonex.com",
      to: "two@example.com",
      subject: "s",
      text: "t",
      html: "<p>t</p>",
    });

    const boundaryOf = (raw: string) => header(raw, "Content-Type")?.match(/boundary="([^"]+)"/)?.[1];
    expect(boundaryOf(first)).not.toBe(boundaryOf(second));
  });

  it("omits an empty extra header rather than sending a blank one", () => {
    const raw = buildMimeMessage({
      from: "a@cotonex.com",
      to: "one@example.com",
      subject: "s",
      text: "t",
      html: "<p>t</p>",
      headers: { "List-Unsubscribe": "" },
    });
    expect(raw).not.toContain("List-Unsubscribe:");
  });
});
