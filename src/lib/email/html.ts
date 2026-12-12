/**
 * HTML that somebody else wrote: an email exported from Sender, Mailchimp,
 * or put together by hand, brought in as a template or a Custom HTML block.
 *
 * Everything here is plain string work, with no DOM, because the same
 * renderer runs in the browser and inside the Deno send function, which has
 * no DOMParser. That rules out leaning on a browser to parse the markup, so
 * the cleaner is a small single-pass tokenizer instead of a set of regular
 * expressions: each `<` either begins a construct it recognises completely —
 * a comment, a declaration, an end tag, or a start tag whose attributes it
 * has read one by one — or it is written out as `&lt;`. Nothing reaches the
 * output that has not been rebuilt from parts this file approved, and there
 * is no nested quantifier for a hostile file to make backtrack.
 *
 * What it removes and why:
 *
 *   - **Scripts and anything that embeds a page or plugin** — script,
 *     iframe, object, embed, svg and friends — with their contents. No mail
 *     client runs them, a few old ones partly do, and the builder previews
 *     this HTML inside the app.
 *   - **Event handlers** (`onclick=` …) and `srcdoc`/`formaction`.
 *   - **URLs with a scheme other than http, https, mailto, tel or cid**, and
 *     `data:` everywhere except images. A `javascript:` link becomes `#`.
 *   - **CSS that executes**: `expression()`, `behavior`, `-moz-binding`,
 *     and `@import`, which would fetch an outside stylesheet on open.
 *   - **The document shell** — html, head, body, meta, link, title — because
 *     the sender wraps every message in its own.
 *
 * `<style>` blocks are not dropped: they are lifted out, cleaned and handed
 * back separately, since exported emails frequently depend on them and the
 * message head is where they belong.
 */

import { escapeHtml, isSafeLinkTarget } from "../sending/message";
import { fillTags } from "../campaign/broadcast";

/* -------------------------------------------------------------- tables -- */

/** Removed together with everything inside them. */
const DROP_WITH_CONTENT = new Set([
  "script",
  "iframe",
  "frame",
  "frameset",
  "object",
  "embed",
  "applet",
  "noscript",
  "noembed",
  "noframes",
  "svg",
  "math",
  "template",
  "textarea",
  "select",
  "title",
  "xmp",
  "plaintext",
]);

/** Removed, but their contents kept. */
const DROP_TAG_ONLY = new Set(["html", "head", "body", "meta", "link", "base", "form", "input", "option"]);

/** Attributes that are never kept, whatever their value. */
const DROP_ATTRIBUTES = new Set(["srcdoc", "formaction", "action", "ping"]);

/** Attributes whose value is a URL and has to be checked as one. */
const URL_ATTRIBUTES = new Set([
  "href",
  "src",
  "background",
  "poster",
  "lowsrc",
  "dynsrc",
  "xlink:href",
  "data",
  "cite",
  "longdesc",
]);

const SAFE_SCHEMES = new Set(["http", "https", "mailto", "tel", "cid"]);
const SAFE_DATA_IMAGE = /^data:image\/(png|jpe?g|gif|webp);/;

/* ------------------------------------------------------------ cleaning -- */

/** Undoes the entity tricks people use to hide `javascript:` from a filter. */
function decodeForCheck(value: string): string {
  return value
    .replace(/&#x([0-9a-f]+);?/gi, (_, hex: string) => String.fromCodePoint(parseInt(hex, 16) || 32))
    .replace(/&#(\d+);?/g, (_, dec: string) => String.fromCodePoint(Number(dec) || 32))
    .replace(/&colon;/gi, ":")
    .replace(/&tab;|&newline;/gi, "")
    .replace(/&amp;/gi, "&")
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000- \u007f-\u009f]+/g, "")
    .toLowerCase();
}

/** A URL attribute's value, kept if harmless, `#` if not. */
function cleanUrl(value: string, attribute: string): string {
  const checked = decodeForCheck(value);
  const scheme = /^([a-z][a-z0-9+.-]*):/.exec(checked)?.[1];
  if (!scheme) return value; // relative, fragment or empty
  if (SAFE_SCHEMES.has(scheme)) return value;
  if (scheme === "data" && attribute !== "href" && SAFE_DATA_IMAGE.test(checked)) return value;
  return "#";
}

/** CSS with the executing parts taken out. Used for style attributes and sheets. */
export function cleanCss(css: string): string {
  return css
    .replace(/<\/?\s*style/gi, "")
    .replace(/</g, "")
    .replace(/@import[^;]*;?/gi, "")
    .replace(/expression\s*\(/gi, "(")
    .replace(/(java|vb)script\s*:/gi, "")
    .replace(/behavior\s*:/gi, "x-behavior:")
    .replace(/-moz-binding/gi, "x-binding");
}

/* ----------------------------------------------------------- tokenizer -- */

type Attribute = { name: string; value: string | undefined };

type StartTag = { name: string; attributes: Attribute[]; end: number };

const NAME = /[a-zA-Z][\w:-]*/y;
const ATTRIBUTE_NAME = /[^\s"'>/=]+/y;
const UNQUOTED = /[^\s>]+/y;
const WHITESPACE = /[\s/]*/y;

function readAt(pattern: RegExp, source: string, at: number): string | undefined {
  pattern.lastIndex = at;
  return pattern.exec(source)?.[0];
}

/**
 * Reads one start tag beginning at `at` (which holds `<`). Returns nothing if
 * it is not a complete, well-formed tag — the caller then escapes the `<`.
 * Linear: every step consumes at least one character or stops.
 */
function readStartTag(source: string, at: number): StartTag | undefined {
  const name = readAt(NAME, source, at + 1);
  if (!name) return undefined;

  let i = at + 1 + name.length;
  const attributes: Attribute[] = [];

  while (i < source.length) {
    i += readAt(WHITESPACE, source, i)?.length ?? 0;
    if (source[i] === ">") return { name: name.toLowerCase(), attributes, end: i + 1 };
    if (i >= source.length) return undefined;

    const attribute = readAt(ATTRIBUTE_NAME, source, i);
    if (!attribute) {
      i += 1; // a stray quote or `=`: skip it rather than fail the whole tag
      continue;
    }
    i += attribute.length;

    let j = i;
    while (source[j] === " " || source[j] === "\t" || source[j] === "\n" || source[j] === "\r") j += 1;

    if (source[j] !== "=") {
      attributes.push({ name: attribute.toLowerCase(), value: undefined });
      continue;
    }

    j += 1;
    while (source[j] === " " || source[j] === "\t" || source[j] === "\n" || source[j] === "\r") j += 1;

    const quote = source[j];
    if (quote === '"' || quote === "'") {
      const close = source.indexOf(quote, j + 1);
      if (close === -1) return undefined;
      attributes.push({ name: attribute.toLowerCase(), value: source.slice(j + 1, close) });
      i = close + 1;
    } else {
      const value = readAt(UNQUOTED, source, j) ?? "";
      attributes.push({ name: attribute.toLowerCase(), value });
      i = j + value.length;
    }
  }

  return undefined;
}

export type CleanOptions = {
  /** Rewrites a link's address — used to add click tracking. Gets the decoded URL. */
  rewriteLink?: (url: string) => string;
};

export type CleanedHtml = {
  html: string;
  /** Every `<style>` block's contents, cleaned, in order. */
  css: string;
};

/** Makes another tool's HTML safe to preview and send. See the file comment. */
export function cleanHtml(source: string, options: CleanOptions = {}): CleanedHtml {
  const out: string[] = [];
  const sheets: string[] = [];
  const lower = source.toLowerCase();

  let i = 0;
  let text = 0;

  const flushText = (until: number) => {
    if (until > text) out.push(source.slice(text, until));
  };

  while (i < source.length) {
    const lt = source.indexOf("<", i);
    if (lt === -1) break;
    i = lt;

    /* Comments are kept: Outlook's conditional comments (`<!--[if mso]>`)
       carry the fixes that make many exported emails render there. */
    if (source.startsWith("<!--", i)) {
      const close = source.indexOf("-->", i + 4);
      flushText(i);
      if (close === -1) {
        /* An unclosed comment swallows the rest, as a browser would. */
        text = source.length;
        break;
      }
      out.push(source.slice(i, close + 3));
      text = i = close + 3;
      continue;
    }

    /* Doctype, CDATA, processing instructions: never needed in a fragment. */
    if (source[i + 1] === "!" || source[i + 1] === "?") {
      const close = source.indexOf(">", i);
      flushText(i);
      text = i = close === -1 ? source.length : close + 1;
      continue;
    }

    if (source[i + 1] === "/") {
      const name = readAt(NAME, source, i + 2);
      const close = name ? source.indexOf(">", i + 2 + name.length) : -1;
      flushText(i);
      if (!name || close === -1) {
        out.push("&lt;");
        text = i = i + 1;
        continue;
      }
      const tag = name.toLowerCase();
      if (!DROP_TAG_ONLY.has(tag) && !DROP_WITH_CONTENT.has(tag) && tag !== "style") out.push(`</${tag}>`);
      text = i = close + 1;
      continue;
    }

    const tag = readStartTag(source, i);
    flushText(i);
    if (!tag) {
      out.push("&lt;");
      text = i = i + 1;
      continue;
    }

    if (tag.name === "style" || DROP_WITH_CONTENT.has(tag.name)) {
      const closeAt = lower.indexOf(`</${tag.name}`, tag.end);
      const inner = source.slice(tag.end, closeAt === -1 ? source.length : closeAt);
      if (tag.name === "style") sheets.push(cleanCss(inner));
      const after = closeAt === -1 ? -1 : source.indexOf(">", closeAt);
      text = i = after === -1 ? source.length : after + 1;
      continue;
    }

    if (DROP_TAG_ONLY.has(tag.name)) {
      text = i = tag.end;
      continue;
    }

    const kept: string[] = [];
    for (const { name, value } of tag.attributes) {
      if (name.startsWith("on") || DROP_ATTRIBUTES.has(name)) continue;
      if (value === undefined) {
        kept.push(name);
        continue;
      }

      let next = value;
      if (URL_ATTRIBUTES.has(name)) {
        next = cleanUrl(value, name);
        if (name === "href" && tag.name === "a" && options.rewriteLink && next !== "#") {
          const decoded = value.replace(/&amp;/g, "&").trim();
          if (isSafeLinkTarget(decoded)) next = escapeHtml(options.rewriteLink(decoded));
        }
      } else if (name === "style") {
        next = cleanCss(value);
      }
      kept.push(`${name}="${next.replace(/"/g, "&quot;")}"`);
    }

    out.push(`<${tag.name}${kept.length ? ` ${kept.join(" ")}` : ""}>`);
    text = i = tag.end;
  }

  flushText(source.length);
  return { html: out.join(""), css: sheets.join("\n") };
}

/* ------------------------------------------------------------ helpers -- */

/**
 * Merge tags filled, values escaped — before cleaning, so a value that ends
 * up inside an attribute is still checked as a URL.
 */
export function fillHtmlTags(html: string, values: Record<string, string> | undefined): string {
  if (!values) return html;
  const escaped = Object.fromEntries(Object.entries(values).map(([key, value]) => [key, escapeHtml(value)]));
  return fillTags(html, escaped);
}

const ENTITIES: Record<string, string> = {
  "&nbsp;": " ",
  "&amp;": "&",
  "&lt;": "<",
  "&gt;": ">",
  "&quot;": '"',
  "&#39;": "'",
  "&rsquo;": "’",
  "&lsquo;": "‘",
  "&ldquo;": "“",
  "&rdquo;": "”",
  "&ndash;": "–",
  "&mdash;": "—",
  "&copy;": "©",
  "&zwnj;": "",
};

/** The readable text of some HTML, for the text/plain part of a message. */
export function htmlToText(html: string): string {
  return cleanHtml(html)
    .html.replace(/<!--[\s\S]*?-->/g, "")
    .replace(/<a\s[^>]*href="(https?:[^"]+)"[^>]*>([\s\S]*?)<\/a>/gi, (_, url: string, label: string) => {
      const words = label.replace(/<[^>]+>/g, "").trim();
      return words ? `${words} (${url.replace(/&amp;/g, "&")})` : url;
    })
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/(p|div|tr|h[1-6]|li|table|blockquote)>/gi, "\n")
    .replace(/<[^>]+>/g, "")
    .replace(/&[a-z]+;|&#\d+;/gi, (entity) => ENTITIES[entity.toLowerCase()] ?? " ")
    .replace(/[ \t\u00a0]+/g, " ")
    .replace(/ *\n */g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/** Every web link in some HTML, for the composer's link list and the report. */
export function htmlLinks(html: string): string[] {
  const found = new Set<string>();
  for (const match of html.matchAll(/href\s*=\s*["']?(https?:\/\/[^"'\s>]+)/gi)) {
    found.add(match[1].replace(/&amp;/g, "&"));
  }
  return [...found];
}

/* -------------------------------------------------------------- import -- */

export type ImportedHtml = {
  /** The whole source, kept as written — the renderer cleans it on every render. */
  html: string;
  /** A page colour found on the source's body, if it set one. */
  pageBackground?: string;
  /** The widest fixed-width table in the source, if it is a sensible email width. */
  contentWidth?: number;
  /** The source's own <title>, as a default name. */
  title?: string;
  /** Things worth telling the person before they send it. */
  warnings: string[];
};

/** Reads an exported email file and reports what will and won't survive. */
export function importHtml(source: string): ImportedHtml {
  const warnings: string[] = [];

  const body = /<body\b([^>]*)>/i.exec(source)?.[1] ?? "";
  const pageBackground =
    /bgcolor\s*=\s*["']?(#[0-9a-f]{3,8})/i.exec(body)?.[1] ??
    /background(?:-color)?\s*:\s*(#[0-9a-f]{3,8})/i.exec(body)?.[1];

  const widths = [...source.matchAll(/<table\b[^>]*\bwidth\s*=\s*["']?(\d{3})(?!%)/gi)]
    .map((match) => Number(match[1]))
    .filter((width) => width >= 480 && width <= 800);
  const contentWidth = widths.length ? Math.max(...widths) : undefined;

  const title = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(source)?.[1]?.trim() || undefined;

  if (/<script\b/i.test(source)) warnings.push("Scripts were found and will be removed — no mail client runs them.");
  if (/<form\b/i.test(source)) warnings.push("Form fields were found and will be removed — mail clients don't submit forms.");

  const relative = [...source.matchAll(/\b(?:src|background)\s*=\s*["']?([^"'\s>]+)/gi)]
    .map((match) => match[1])
    .filter((url) => !/^(https?:|cid:|data:|#|\{\{)/i.test(url));
  if (relative.length) {
    warnings.push(
      `${relative.length} picture${relative.length === 1 ? " uses" : "s use"} a file path instead of a web address ` +
        `(for example “${relative[0].slice(0, 60)}”). Buyers won't see ${relative.length === 1 ? "it" : "them"} — ` +
        "upload the picture and replace the address in the HTML.",
    );
  }

  if (/\*\|[A-Z_]+\|\*|\[\[[a-z_]+\]\]|\{\$[a-z_]+\}/i.test(source)) {
    warnings.push(
      "This file has merge tags from another tool (like *|FNAME|*). Replace them with ours, such as {{first_name}}, or they'll be sent as written.",
    );
  }

  if (/unsubscribe/i.test(source)) {
    warnings.push(
      "This file has its own unsubscribe text. Ours is added to every email automatically, so you can remove the old one.",
    );
  }

  return { html: source, pageBackground, contentWidth, title, warnings };
}
