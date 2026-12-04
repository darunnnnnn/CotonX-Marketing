/**
 * Building an email message by hand.
 *
 * Resend takes a JSON object and assembles the message itself. The Gmail API
 * does not: it takes a complete RFC 5322 message and sends exactly those
 * bytes. So one of the two routes out of this building needs a real MIME
 * encoder, and this is it.
 *
 * It lives in src/ rather than beside the Edge Function because the Edge
 * Function imports it from here, the same way gmail-sync imports the
 * ingestion code. One copy, used by the worker that sends and by the tests
 * that check it. Nothing here touches the network or any Deno or browser API
 * beyond TextEncoder and btoa, both of which exist in all three runtimes.
 *
 * The details below look like pedantry and are not. A buyer in Germany with
 * an umlaut in their name, a subject line in Tamil, a quoted-printable body
 * broken at the wrong byte — each of these is a message that arrives looking
 * broken, or lands in spam, or does not arrive at all.
 */

const CRLF = "\r\n";

/** UTF-8 safe base64. btoa alone mangles anything above U+00FF. */
export function base64(input: string | Uint8Array): string {
  const bytes = typeof input === "string" ? new TextEncoder().encode(input) : input;
  let binary = "";
  /* Chunked, because spreading a megabyte of bytes into String.fromCharCode
     blows the argument limit. A long marketing email gets nowhere near that,
     but an embedded image would. */
  const chunk = 8192;
  for (let index = 0; index < bytes.length; index += chunk) {
    binary += String.fromCharCode(...bytes.subarray(index, index + chunk));
  }
  return btoa(binary);
}

export function base64Url(input: string | Uint8Array): string {
  return base64(input).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

/** base64 broken into the 76-character lines the standard requires. */
function base64Body(text: string): string {
  return (base64(text).match(/.{1,76}/g) ?? []).join(CRLF);
}

const isAscii = (value: string) => !/[^\u0020-\u007e]/.test(value);

/**
 * RFC 2047 encoding for a header value.
 *
 * Only needed when the value is not plain ASCII, and skipped when it is —
 * an unnecessarily encoded subject line is harder for a spam filter to read
 * and harder for a person debugging to recognise.
 */
export function encodeHeaderWord(value: string): string {
  if (isAscii(value)) return value;

  /* An encoded word may be 75 characters in total. `=?UTF-8?B?` and `?=`
     spend 12 of them, leaving 63 for the base64 — and base64 comes in groups
     of four, so 60 characters, which is 45 bytes of input.

     The budget is in *bytes*, not characters: a Tamil letter costs three and
     an emoji four, so counting characters would overrun the limit by triple
     and produce a header a strict receiver rejects. The split is still on
     whole characters, because half a character encoded on its own decodes to
     mojibake. */
  const BYTES_PER_WORD = 45;
  const encoder = new TextEncoder();

  const chunks: string[] = [];
  let current = "";
  let used = 0;

  for (const char of value) {
    const cost = encoder.encode(char).length;
    if (used + cost > BYTES_PER_WORD && current) {
      chunks.push(current);
      current = "";
      used = 0;
    }
    current += char;
    used += cost;
  }
  if (current) chunks.push(current);

  /* Folded with CRLF and a leading space, which is how a header value
     continues onto another line. */
  return chunks.map((chunk) => `=?UTF-8?B?${base64(chunk)}?=`).join(`${CRLF} `);
}

/**
 * A From or To header.
 *
 * The address is never encoded — it is ASCII by definition here, and an
 * encoded address is not an address. Only the display name is.
 */
export function formatAddress(email: string, name?: string): string {
  const clean = name?.trim();
  if (!clean) return email;
  /* A comma, colon or quote in a display name ends the address as far as a
     parser is concerned, so such a name must be quoted or encoded. */
  if (isAscii(clean)) return `"${clean.replace(/["\\]/g, "")}" <${email}>`;
  return `${encodeHeaderWord(clean)} <${email}>`;
}

export type MimeMessage = {
  from: string;
  fromName?: string;
  to: string;
  toName?: string;
  replyTo?: string;
  subject: string;
  text: string;
  html: string;
  /** Extra headers — List-Unsubscribe and friends. */
  headers?: Record<string, string>;
};

/**
 * One alternative-part message: plain text for the clients and filters that
 * want it, HTML for everyone else.
 *
 * Both parts are always present. A marketing email with no plain-text
 * alternative is a documented spam signal, and it is also the version that
 * gets read when a mail client is set to refuse HTML.
 */
export function buildMimeMessage(message: MimeMessage): string {
  /* Deterministic enough to be unique, without needing a random source: the
     boundary only has to not appear in the body. */
  const boundary = `--=_cotonex_${base64Url(`${message.to}${Date.now()}`).slice(0, 24)}`;

  const headers: [string, string][] = [
    ["From", formatAddress(message.from, message.fromName)],
    ["To", formatAddress(message.to, message.toName)],
    ["Subject", encodeHeaderWord(message.subject)],
    ["MIME-Version", "1.0"],
    ["Date", new Date().toUTCString()],
  ];

  if (message.replyTo) headers.push(["Reply-To", message.replyTo]);
  for (const [name, value] of Object.entries(message.headers ?? {})) {
    if (value) headers.push([name, value]);
  }
  headers.push(["Content-Type", `multipart/alternative; boundary="${boundary}"`]);

  const lines = headers.map(([name, value]) => `${name}: ${value}`);

  lines.push(
    "",
    `--${boundary}`,
    'Content-Type: text/plain; charset="UTF-8"',
    "Content-Transfer-Encoding: base64",
    "",
    base64Body(message.text),
    `--${boundary}`,
    'Content-Type: text/html; charset="UTF-8"',
    "Content-Transfer-Encoding: base64",
    "",
    base64Body(message.html),
    `--${boundary}--`,
    "",
  );

  return lines.join(CRLF);
}
