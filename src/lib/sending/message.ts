/**
 * Turning a composed broadcast into the two bodies that actually go out.
 *
 * The composer gives us plain text with {{merge_tags}} already filled. What a
 * provider needs is a plain-text part, an HTML part, a tracking pixel, links
 * rewritten so a click can be attributed, and an unsubscribe route that works
 * whether the reader clicks the footer or uses their mail client's own
 * unsubscribe button.
 *
 * All of it is pure string work, so the worker that sends and the preview on
 * screen can use the same code and the person composing sees what will arrive.
 *
 * On escaping: the body is plain text typed by a person, and it is escaped
 * before anything else happens to it. A buyer's company name containing an
 * ampersand, or a stray angle bracket in a hand-written message, would
 * otherwise produce broken HTML in thirty thousand inboxes.
 */

const ESCAPES: Record<string, string> = {
  "&": "&amp;",
  "<": "&lt;",
  ">": "&gt;",
  '"': "&quot;",
  "'": "&#39;",
};

export function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (char) => ESCAPES[char]);
}

/** Escaped for use inside a URL query string. */
const enc = encodeURIComponent;

/* ------------------------------------------------------------ tracking -- */

export type TrackingConfig = {
  /** Where the tracking endpoints live, e.g. https://<ref>.supabase.co/functions/v1/broadcast-track */
  baseUrl: string;
  recipientId: string;
  trackOpens: boolean;
  trackClicks: boolean;
};

export const openPixelUrl = (base: string, recipient: string) =>
  `${base.replace(/\/$/, "")}/open/${recipient}.gif`;

export const clickUrl = (base: string, recipient: string, target: string) =>
  `${base.replace(/\/$/, "")}/click/${recipient}?u=${enc(target)}`;

export const unsubscribeUrl = (base: string, recipient: string) =>
  `${base.replace(/\/$/, "")}/unsubscribe/${recipient}`;

/**
 * The URL pattern a click redirect must never follow.
 *
 * The redirect endpoint takes a target as a query parameter, which is an open
 * redirect unless it refuses anything but http and https — otherwise a link
 * in a sent email becomes a way to launch `javascript:` or `data:` from a
 * cotonex-looking URL.
 */
export function isSafeLinkTarget(url: string): boolean {
  try {
    const parsed = new URL(url);
    return parsed.protocol === "http:" || parsed.protocol === "https:";
  } catch {
    return false;
  }
}

/* ---------------------------------------------------------------- HTML -- */

const URL_PATTERN = /https?:\/\/[^\s<>"')\]]+/gi;

/**
 * Plain text to HTML: paragraphs on blank lines, line breaks inside them,
 * and bare URLs turned into links.
 *
 * Deliberately plain. A broadcast to textile buyers is a letter, not a
 * newsletter with a hero image, and a letter that looks like a letter gets
 * read and gets through filters. There is no template to configure because
 * there is nothing here worth configuring.
 */
export function textToHtml(body: string, tracking?: TrackingConfig): string {
  const paragraphs = body
    .replace(/\r\n/g, "\n")
    .split(/\n{2,}/)
    .map((block) => block.trim())
    .filter(Boolean);

  return paragraphs
    .map((block) => {
      const withLinks = escapeHtml(block).replace(URL_PATTERN, (match) => {
        /* The escaping above has already turned & into &amp; inside the URL;
           undone here so the href is the real address, then re-escaped as an
           attribute value. */
        const target = match.replace(/&amp;/g, "&");
        if (!isSafeLinkTarget(target)) return match;
        const href =
          tracking?.trackClicks && tracking.baseUrl
            ? clickUrl(tracking.baseUrl, tracking.recipientId, target)
            : target;
        return `<a href="${escapeHtml(href)}" target="_blank" rel="noreferrer noopener">${match}</a>`;
      });
      return `<p>${withLinks.replace(/\n/g, "<br />")}</p>`;
    })
    .join("\n");
}

/**
 * The preheader: the line a mail client shows after the subject.
 *
 * Hidden in the body because that is the only place a mail client reads it
 * from. The padding characters stop the client filling the rest of the
 * preview line with the first words of the message, which is what makes an
 * unpadded preheader look like a mistake.
 */
function preheaderBlock(preheader: string): string {
  const padding = "&nbsp;&zwnj;".repeat(60);
  return (
    `<div style="display:none;max-height:0;overflow:hidden;mso-hide:all">` +
    `${escapeHtml(preheader)}${padding}</div>`
  );
}

export type OutgoingMessage = {
  subject: string;
  text: string;
  html: string;
  headers: Record<string, string>;
};

/**
 * A designed email, already rendered by lib/email/render.
 *
 * Passed in rather than rendered here, so that this module stays the single
 * place that owns the footer, the unsubscribe route and the tracking pixel.
 * A designer that emitted its own complete document would be a second place
 * those could go missing from, and the unsubscribe link is not optional.
 */
export type DesignedBody = {
  /** The content table. */
  content: string;
  /** Dark-mode and mobile rules for the head. */
  styles: string;
};

export type BuildOptions = {
  subject: string;
  /** The plain-text part. With a design, this is generated from the blocks. */
  body: string;
  /** When present, the HTML part is built from this instead of from `body`. */
  design?: DesignedBody;
  /** Page background behind the content table, for a designed email. */
  pageBackground?: string;
  preheader?: string;
  /** Shown in the footer, because a bulk message has to say who sent it. */
  senderName: string;
  senderAddress: string;
  /** Postal or company identification line for the footer. Optional. */
  senderLocation?: string;
  tracking?: TrackingConfig;
};

/**
 * Assembles the final message.
 *
 * The unsubscribe link is not optional and there is no flag to turn it off.
 * Bulk commercial mail without a working opt-out is unlawful in most of the
 * markets in this database (GDPR in the EU, CAN-SPAM in the US, PECR in the
 * UK), and separately it is the difference between a reader who leaves and a
 * reader who reports the message as spam — which damages delivery for every
 * message after it.
 *
 * List-Unsubscribe and List-Unsubscribe-Post go in the headers so that Gmail
 * and Outlook show their own one-click unsubscribe button. Readers use it in
 * preference to hunting for a footer link, and a provider seeing it treats
 * the sender as better behaved.
 */
export function buildOutgoing(options: BuildOptions): OutgoingMessage {
  const { tracking } = options;
  const unsubscribe =
    tracking?.baseUrl && tracking.recipientId
      ? unsubscribeUrl(tracking.baseUrl, tracking.recipientId)
      : undefined;

  const footerText = [
    `${options.senderName} · ${options.senderAddress}`,
    options.senderLocation,
    unsubscribe
      ? `You are receiving this because you have corresponded with us about textile sourcing. To stop receiving these messages: ${unsubscribe}`
      : undefined,
  ]
    .filter(Boolean)
    .join("\n");

  const text = `${options.body.trim()}\n\n--\n${footerText}\n`;

  const footerHtml =
    `<hr style="border:none;border-top:1px solid #e3e3e0;margin:28px 0 14px" />` +
    `<p style="color:#6b6b66;font-size:12px;line-height:1.5;margin:0">` +
    `${escapeHtml(options.senderName)} · ` +
    `<a href="mailto:${escapeHtml(options.senderAddress)}" style="color:#6b6b66">` +
    `${escapeHtml(options.senderAddress)}</a>` +
    (options.senderLocation ? `<br />${escapeHtml(options.senderLocation)}` : "") +
    `<br />You are receiving this because you have corresponded with us about ` +
    `textile sourcing.` +
    (unsubscribe
      ? ` <a href="${escapeHtml(unsubscribe)}" style="color:#6b6b66;text-decoration:underline">` +
        `Unsubscribe</a>.`
      : "") +
    `</p>`;

  /* A tracking pixel last, after the footer, so that a mail client clipping a
     long message does not clip the unsubscribe link to keep the pixel. */
  const pixel =
    tracking?.trackOpens && tracking.baseUrl
      ? `<img src="${escapeHtml(openPixelUrl(tracking.baseUrl, tracking.recipientId))}" ` +
        `width="1" height="1" alt="" style="display:block;border:0;width:1px;height:1px" />`
      : "";

  /* A designed email supplies its own content table and its own head rules;
     a plain one is wrapped in the letter layout this module has always used.
     Either way the footer and the pixel are appended here, by this function,
     so there is exactly one code path that can omit them — and it does not. */
  const page = options.pageBackground ?? (options.design ? "#f4f4f2" : "#ffffff");

  const inner = options.design
    ? options.design.content +
      `<table role="presentation" cellpadding="0" cellspacing="0" border="0" width="600" ` +
      `align="center" style="width:600px;max-width:100%;margin:0 auto;">` +
      `<tr><td style="padding:0 24px 24px;font-family:-apple-system,BlinkMacSystemFont,` +
      `'Segoe UI',Helvetica,Arial,sans-serif;">${footerHtml}${pixel}</td></tr></table>`
    : `<div style="max-width:600px;margin:0 auto;padding:24px;` +
      `font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Helvetica,Arial,sans-serif;` +
      `font-size:15px;line-height:1.6;color:#1a1a18">` +
      textToHtml(options.body, tracking) +
      footerHtml +
      pixel +
      `</div>`;

  const html =
    `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8" />` +
    `<meta name="viewport" content="width=device-width,initial-scale=1" />` +
    `<meta name="color-scheme" content="light dark" />` +
    `<meta name="supported-color-schemes" content="light dark" />` +
    `<title>${escapeHtml(options.subject)}</title>` +
    (options.design ? `<style>${options.design.styles}</style>` : "") +
    `</head>` +
    `<body class="page" style="margin:0;padding:0;background:${page}">` +
    (options.preheader ? preheaderBlock(options.preheader) : "") +
    inner +
    `</body></html>`;

  const headers: Record<string, string> = {};
  if (unsubscribe) {
    headers["List-Unsubscribe"] = `<${unsubscribe}>, <mailto:${options.senderAddress}?subject=unsubscribe>`;
    headers["List-Unsubscribe-Post"] = "List-Unsubscribe=One-Click";
  }
  /* Marks the message as bulk, which is honest and which stops some systems
     sending an out-of-office reply back to the sending mailbox. */
  headers["Precedence"] = "bulk";
  headers["Auto-Submitted"] = "auto-generated";

  return { subject: options.subject, text, html, headers };
}
