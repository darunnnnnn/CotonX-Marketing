/**
 * Blocks to the HTML that actually arrives.
 *
 * Pure: a document plus merge values in, a string out. The preview pane, the
 * test send and the real send all call this, so what a person approves on
 * screen is byte-for-byte what a buyer opens. A designer tool where the
 * preview is a second implementation is a designer tool that lies.
 *
 * The HTML here looks twenty years old because it has to be. Mail clients are
 * not browsers:
 *
 *   - **Tables, not divs.** Outlook on Windows renders through Word, which
 *     has no flexbox, no grid and no reliable block layout. Nested tables are
 *     the only construct every client agrees on.
 *
 *   - **Inline styles, not classes** — for everything that matters. Gmail
 *     strips `<style>` entirely in some contexts (forwarded mail, the Android
 *     app with multiple accounts). So every colour, size and padding is
 *     inline, and the `<style>` block carries only the two things that
 *     *cannot* be inline and are safe to lose: the dark-mode overrides and
 *     the mobile stacking rules. Losing them degrades to a correct, light,
 *     desktop-width email rather than a broken one.
 *
 *   - **No script, no forms, no live countdown.** See `timer` below.
 */

import { escapeHtml, clickUrl, isSafeLinkTarget } from "../sending/message";
import type { TrackingConfig } from "../sending/message";
import { fillTags } from "../campaign/broadcast";
import { SOCIAL_LABELS } from "./blocks";
import { cleanCss, cleanHtml, fillHtmlTags, htmlLinks, htmlToText } from "./html";
import type {
  Align,
  Block,
  BlockStyle,
  ButtonBlock,
  ContainerBlock,
  EmailDocument,
  EmailTheme,
  HeadlineBlock,
  HtmlBlock,
  ImageBlock,
  LogoBlock,
  MenuBlock,
  ParagraphBlock,
  ProductBlock,
  SeparatorBlock,
  SocialBlock,
  TimerBlock,
  VideoBlock,
} from "./blocks";

export type RenderMode = "light" | "dark";

export type RenderOptions = {
  /** Merge values. Omitted, tags are left as written so the builder shows them. */
  values?: Record<string, string>;
  tracking?: TrackingConfig;
  /**
   * `dark` writes the dark palette inline, for the preview toggle. Sending
   * always uses `light` plus the media query, because the reader's client —
   * not the sender — decides which applies.
   */
  mode?: RenderMode;
  /**
   * Adds `data-block-*` hooks so the builder's canvas can map a click back
   * to a block. Off when sending: the canvas and the email are then the same
   * bytes apart from these attributes, which is close enough that a bug can
   * not hide in the difference, and no recipient receives our editor's
   * internal ids.
   */
  editing?: boolean;
};

export type RenderedEmail = {
  /** The content table. Goes inside the wrapper buildOutgoing provides. */
  content: string;
  /** CSS for the document head: dark-mode overrides and mobile stacking. */
  styles: string;
  /** The text/plain alternative, generated from the same tree. */
  text: string;
};

/* ---------------------------------------------------------------- utils -- */

const px = (value: number) => `${Math.round(value)}px`;

const pad = (spacing: BlockStyle["padding"]) =>
  `${px(spacing.top)} ${px(spacing.right)} ${px(spacing.bottom)} ${px(spacing.left)}`;

const borderCss = (border: BlockStyle["border"]) =>
  border.width > 0 ? `border:${px(border.width)} ${border.style} ${border.color};` : "";

const radiusCss = (radius: number) => (radius > 0 ? `border-radius:${px(radius)};` : "");

/** An attribute value. Quotes and angle brackets both have to go. */
const attr = (value: string) => escapeHtml(value);

/**
 * A href that is safe to put in an email, with click tracking applied.
 *
 * Anything that is not http or https becomes `#`. A `javascript:` URL typed
 * into the builder would otherwise ship to every recipient, and some clients
 * — notably older desktop ones — will run it.
 */
function href(raw: string, options: RenderOptions): string {
  const target = (raw ?? "").trim();
  if (!target || !isSafeLinkTarget(target)) return "#";

  const { tracking } = options;
  return tracking?.trackClicks && tracking.baseUrl
    ? clickUrl(tracking.baseUrl, tracking.recipientId, target)
    : target;
}

/** Merge tags filled, then escaped. Order matters: a buyer's company may contain `&`. */
function text(raw: string, options: RenderOptions): string {
  const filled = options.values ? fillTags(raw ?? "", options.values) : (raw ?? "");
  return escapeHtml(filled);
}

/** The same, unescaped — only for building a plain-text part. */
function plain(raw: string, options: RenderOptions): string {
  return options.values ? fillTags(raw ?? "", options.values) : (raw ?? "");
}

const URL_PATTERN = /https?:\/\/[^\s<>"')\]]+/gi;

/** Turns bare URLs in body text into links, after escaping. */
function linkify(escaped: string, colour: string, options: RenderOptions): string {
  return escaped.replace(URL_PATTERN, (match) => {
    const target = match.replace(/&amp;/g, "&");
    if (!isSafeLinkTarget(target)) return match;
    return (
      `<a href="${attr(href(target, options))}" target="_blank" rel="noreferrer noopener" ` +
      `style="color:${colour};text-decoration:underline">${match}</a>`
    );
  });
}

/* ------------------------------------------------------------ the cell -- */

/**
 * Every block is one table row, so that padding, background and border
 * behave the same for all of them and a block can be reordered without
 * anything around it changing.
 *
 * The per-block class is what the dark-mode media query hooks onto. It is
 * only ever an override: the inline style already says what a client that
 * ignores `<style>` should do.
 */
function cell(block: Block, inner: string, mode: RenderMode, editing = false): string {
  const { style } = block;
  const background =
    mode === "dark" ? (style.darkBackground ?? style.background) : style.background;

  const visibility =
    style.visibility === "desktop"
      ? " only-desktop"
      : style.visibility === "mobile"
        ? " only-mobile"
        : "";

  const css =
    `padding:${pad(style.padding)};` +
    (background ? `background-color:${background};` : "") +
    borderCss(style.border) +
    radiusCss(style.border.radius);

  const hooks = editing ? ` data-block-id="${block.id}" data-block-kind="${block.kind}"` : "";

  return (
    `<tr class="blk blk-${block.id}${visibility}"${hooks}>` +
    `<td class="blkc blkc-${block.id}" style="${css}">${inner}</td>` +
    `</tr>`
  );
}

const colourFor = (light: string, dark: string | undefined, mode: RenderMode) =>
  mode === "dark" ? (dark ?? light) : light;

/* ---------------------------------------------------------- each block -- */

function headline(block: HeadlineBlock & Block, theme: EmailTheme, options: RenderOptions): string {
  const mode = options.mode ?? "light";
  const tag = `h${block.level}`;
  const colour = colourFor(block.color, block.darkColor, mode);

  const decoration = [
    block.italic ? "font-style:italic;" : "",
    block.underline ? "text-decoration:underline;" : "text-decoration:none;",
  ].join("");

  return (
    `<${tag} class="tx tx-${block.id}" style="margin:0;font-family:${theme.fontFamily};` +
    `font-size:${px(block.fontSize)};line-height:${block.lineHeight};` +
    `font-weight:${block.bold ? 700 : 400};color:${colour};text-align:${block.align};` +
    `${decoration}">${text(block.text, options)}</${tag}>`
  );
}

function paragraph(
  block: ParagraphBlock & Block,
  theme: EmailTheme,
  options: RenderOptions,
): string {
  const mode = options.mode ?? "light";
  const colour = colourFor(block.color, block.darkColor, mode);

  const paragraphs = plain(block.text, options)
    .replace(/\r\n/g, "\n")
    .split(/\n{2,}/)
    .map((part) => part.trim())
    .filter(Boolean);

  const style =
    `margin:0 0 ${px(Math.round(block.fontSize * 0.8))};font-family:${theme.fontFamily};` +
    `font-size:${px(block.fontSize)};line-height:${block.lineHeight};color:${colour};` +
    `text-align:${block.align}`;

  const body = paragraphs
    .map((part) => {
      const escaped = escapeHtml(part).replace(/\n/g, "<br />");
      return `<p class="tx tx-${block.id}" style="${style}">${linkify(escaped, block.linkColor, options)}</p>`;
    })
    .join("");

  /* An empty paragraph block still occupies its row rather than collapsing,
     so the spacing a person set does not vanish while they are mid-edit. */
  return body || `<p class="tx tx-${block.id}" style="${style}">&nbsp;</p>`;
}

/**
 * A button.
 *
 * Built as a table with a background colour rather than a styled `<a>`,
 * because Outlook ignores padding on inline elements and would render the
 * label as bare text with no button around it at all.
 */
function button(block: ButtonBlock & Block, theme: EmailTheme, options: RenderOptions): string {
  const width = block.fullWidth ? ' width="100%"' : "";
  const cellStyle =
    `background-color:${block.background};${radiusCss(block.radius)}` +
    `padding:${px(block.paddingY)} ${px(block.paddingX)};text-align:center;`;

  const anchor =
    `<a href="${attr(href(block.href, options))}" target="_blank" rel="noreferrer noopener" ` +
    `style="display:inline-block;font-family:${theme.fontFamily};font-size:${px(block.fontSize)};` +
    `font-weight:${block.bold ? 700 : 400};color:${block.color};text-decoration:none;">` +
    `${text(block.label, options)}</a>`;

  return (
    `<table role="presentation" cellpadding="0" cellspacing="0" border="0"${width} ` +
    `style="margin:${block.align === "center" ? "0 auto" : block.align === "right" ? "0 0 0 auto" : "0"};">` +
    `<tr><td style="${cellStyle}">${anchor}</td></tr></table>`
  );
}

function image(block: ImageBlock & Block, options: RenderOptions): string {
  if (!block.src.trim()) return placeholder("Image", block.align, options);

  const img =
    `<img src="${attr(block.src)}" alt="${attr(block.alt)}" width="${block.width}%" ` +
    `style="display:block;width:${block.width}%;max-width:100%;height:auto;border:0;` +
    `${radiusCss(block.radius)}outline:none;text-decoration:none;" />`;

  const wrapped = block.href?.trim()
    ? `<a href="${attr(href(block.href, options))}" target="_blank" rel="noreferrer noopener">${img}</a>`
    : img;

  return `<div style="text-align:${block.align};">${wrapped}</div>`;
}

function logo(block: LogoBlock & Block, options: RenderOptions): string {
  if (!block.src.trim()) return placeholder("Logo", block.align, options);

  const img =
    `<img src="${attr(block.src)}" alt="${attr(block.alt)}" width="${block.width}" ` +
    `style="display:inline-block;width:${px(block.width)};max-width:100%;height:auto;border:0;" />`;

  const wrapped = block.href?.trim()
    ? `<a href="${attr(href(block.href, options))}" target="_blank" rel="noreferrer noopener">${img}</a>`
    : img;

  return `<div style="text-align:${block.align};">${wrapped}</div>`;
}

/**
 * What an image block shows before anyone has chosen an image.
 *
 * It renders in the real email too, rather than being stripped: a block with
 * no image is a mistake, and a visible grey box in the test send is how the
 * person notices before the real one goes out.
 */
/**
 * Stands in for something not filled in yet — in the editor only.
 *
 * A dashed "not set yet" box is a prompt for the person designing, and an
 * embarrassment in a buyer's inbox. A send (or any render without `editing`)
 * leaves the slot empty instead, so a template sent with one image still
 * unchosen reads as a shorter email rather than an unfinished one.
 */
function placeholder(label: string, align: Align, options: RenderOptions): string {
  if (!options.editing) return "";
  return (
    `<div style="text-align:${align};"><div style="display:inline-block;width:100%;` +
    `padding:28px 0;background:#f0efed;border:1px dashed #c9c7c2;border-radius:4px;` +
    `font-family:${"Arial, sans-serif"};font-size:12px;color:#8a8780;text-align:center;">` +
    `${escapeHtml(label)} — not set yet</div></div>`
  );
}

function separator(block: SeparatorBlock & Block, options: RenderOptions): string {
  const mode = options.mode ?? "light";
  const colour = colourFor(block.color, block.darkColor, mode);
  const margin =
    block.align === "center" ? "0 auto" : block.align === "right" ? "0 0 0 auto" : "0";

  return (
    `<table role="presentation" cellpadding="0" cellspacing="0" border="0" ` +
    `style="width:${block.width}%;margin:${margin};"><tr><td class="sep sep-${block.id}" ` +
    `style="border-top:${px(block.thickness)} ${block.lineStyle} ${colour};font-size:0;line-height:0;">` +
    `&nbsp;</td></tr></table>`
  );
}

/**
 * Social icons as lettered discs.
 *
 * Drawn rather than linked to image files on purpose: a hosted icon set is
 * one more thing to keep alive, and every mail client blocks remote images by
 * default — so an icon set would show as six broken squares on first open,
 * which is the first impression. A coloured disc with a letter is built from
 * table cells and background colours, which always render.
 */
function social(block: SocialBlock & Block, theme: EmailTheme, options: RenderOptions): string {
  const links = block.links.filter((link) => link.href.trim());
  if (links.length === 0) return placeholder("Social links", block.align, options);

  const cells = links
    .map((link) => {
      const label = SOCIAL_LABELS[link.network] ?? link.network;
      const letter = label.slice(0, 1).toUpperCase();
      return (
        `<td style="padding:0 ${px(block.gap / 2)};">` +
        `<a href="${attr(href(link.href, options))}" target="_blank" rel="noreferrer noopener" ` +
        `title="${attr(label)}" style="text-decoration:none;">` +
        `<table role="presentation" cellpadding="0" cellspacing="0" border="0"><tr>` +
        `<td width="${block.size}" height="${block.size}" align="center" valign="middle" ` +
        `style="width:${px(block.size)};height:${px(block.size)};` +
        `background-color:${block.iconBackground};border-radius:${px(block.size)};` +
        `font-family:${theme.fontFamily};font-size:${px(Math.round(block.size * 0.42))};` +
        `font-weight:700;color:${block.iconColor};text-align:center;">${letter}</td>` +
        `</tr></table></a></td>`
      );
    })
    .join("");

  const margin =
    block.align === "center" ? "0 auto" : block.align === "right" ? "0 0 0 auto" : "0";

  return (
    `<table role="presentation" cellpadding="0" cellspacing="0" border="0" ` +
    `style="margin:${margin};"><tr>${cells}</tr></table>`
  );
}

function menu(block: MenuBlock & Block, theme: EmailTheme, options: RenderOptions): string {
  const items = block.items.filter((item) => item.label.trim());
  if (items.length === 0) return placeholder("Menu", block.align, options);

  const mode = options.mode ?? "light";
  const colour = colourFor(block.color, block.darkColor, mode);

  const cells = items
    .map(
      (item) =>
        `<td style="padding:0 ${px(block.gap / 2)};white-space:nowrap;">` +
        `<a class="tx tx-${block.id}" href="${attr(href(item.href, options))}" target="_blank" ` +
        `rel="noreferrer noopener" style="font-family:${theme.fontFamily};` +
        `font-size:${px(block.fontSize)};font-weight:${block.bold ? 700 : 400};color:${colour};` +
        `text-decoration:none;">${text(item.label, options)}</a></td>`,
    )
    .join("");

  const margin =
    block.align === "center" ? "0 auto" : block.align === "right" ? "0 0 0 auto" : "0";

  return (
    `<table role="presentation" cellpadding="0" cellspacing="0" border="0" ` +
    `style="margin:${margin};"><tr>${cells}</tr></table>`
  );
}

function product(block: ProductBlock & Block, theme: EmailTheme, options: RenderOptions): string {
  const picture = block.image.trim()
    ? `<img src="${attr(block.image)}" alt="${attr(block.alt)}" width="100%" ` +
      `style="display:block;width:100%;max-width:100%;height:auto;border:0;border-radius:4px;" />`
    : placeholder("Product image", "center", options);

  /* A product card's colours are chosen against a light card. On a dark one
     the near-black title disappears, so in dark mode both switch to the
     theme's dark text colour — inline for the preview toggle, and through
     the stylesheet's dark rules (keyed on these classes) when sending. */
  const dark = (options.mode ?? "light") === "dark";
  const titleColour = dark ? theme.darkTextColor : block.titleColor;
  const textColour = dark ? theme.darkTextColor : block.textColor;

  const price = block.price.trim()
    ? `<div class="pt-${block.id}" style="font-family:${theme.fontFamily};font-size:16px;font-weight:700;` +
      `color:${titleColour};padding-top:4px;">${text(block.price, options)}</div>`
    : "";

  const cta = block.buttonLabel.trim()
    ? `<div style="padding-top:12px;"><a href="${attr(href(block.href, options))}" ` +
      `target="_blank" rel="noreferrer noopener" style="display:inline-block;` +
      `background-color:${block.buttonBackground};color:${block.buttonColor};` +
      `font-family:${theme.fontFamily};font-size:14px;font-weight:600;text-decoration:none;` +
      `padding:10px 20px;border-radius:6px;">${text(block.buttonLabel, options)}</a></div>`
    : "";

  return (
    `<table role="presentation" cellpadding="0" cellspacing="0" border="0" width="100%">` +
    `<tr><td style="text-align:${block.align};">${picture}` +
    `<div class="pt-${block.id}" style="font-family:${theme.fontFamily};font-size:17px;font-weight:700;` +
    `color:${titleColour};padding-top:12px;">${text(block.title, options)}</div>` +
    `<div class="pd-${block.id}" style="font-family:${theme.fontFamily};font-size:14px;line-height:1.5;` +
    `color:${textColour};${dark ? "opacity:0.8;" : ""}padding-top:4px;">${text(block.description, options)}</div>` +
    `${price}${cta}</td></tr></table>`
  );
}

/**
 * A video, as a poster frame that links out.
 *
 * No mail client plays embedded video, so this is honest about being a link.
 * The play triangle is a text character over the image rather than a second
 * hosted asset.
 */
function video(block: VideoBlock & Block, theme: EmailTheme, options: RenderOptions): string {
  if (!block.thumbnail.trim()) return placeholder("Video thumbnail", block.align, options);

  const poster =
    `<img src="${attr(block.thumbnail)}" alt="${attr(block.alt)}" width="${block.width}%" ` +
    `style="display:block;width:${block.width}%;max-width:100%;height:auto;border:0;" />`;

  const overlay = block.playButton
    ? `<div style="font-family:${theme.fontFamily};font-size:40px;line-height:1;` +
      `color:${block.playButtonColor};text-shadow:0 1px 6px rgba(0,0,0,.45);` +
      `margin-top:-12%;position:relative;">&#9654;</div>`
    : "";

  return (
    `<div style="text-align:${block.align};">` +
    `<a href="${attr(href(block.href, options))}" target="_blank" rel="noreferrer noopener" ` +
    `style="text-decoration:none;">${poster}${overlay}</a></div>`
  );
}

/**
 * A deadline, printed.
 *
 * Deliberately not a live countdown. Email cannot run JavaScript, so every
 * tool that shows ticking digits is requesting an animated GIF from a server
 * that renders the clock per open — which means a third-party image host, a
 * tracking request on every open, and a broken image the day that service
 * goes down or the reader blocks remote images.
 *
 * Printing the deadline needs none of that and says the same thing. If a
 * ticking clock is ever genuinely wanted, it belongs behind an image service
 * we run, and this block would gain a `src` rather than changing shape.
 */
function timer(block: TimerBlock & Block, theme: EmailTheme, options: RenderOptions): string {
  const mode = options.mode ?? "light";
  const colour = colourFor(block.color, block.darkColor, mode);

  const when = new Date(block.deadline);
  const readable = Number.isNaN(when.getTime())
    ? "a date that has not been set"
    : when.toLocaleDateString("en-GB", {
        weekday: "long",
        day: "numeric",
        month: "long",
        year: "numeric",
      });

  return (
    `<div style="text-align:${block.align};font-family:${theme.fontFamily};">` +
    `<span style="font-size:${px(block.fontSize)};color:${colour};">` +
    `${text(block.label, options)}</span> ` +
    `<span class="tx tx-${block.id}" style="font-size:${px(block.fontSize + 2)};font-weight:700;` +
    `color:${block.accent};">${escapeHtml(readable)}</span></div>`
  );
}

/**
 * A container: one or two columns of further blocks.
 *
 * Two columns are real table cells with a width each, plus a `col` class the
 * mobile media query turns into full-width blocks. Where the media query is
 * stripped the email stays two columns on a phone — narrow, but intact.
 */
/**
 * Somebody else's HTML, cleaned on every render rather than once on import:
 * the stored markup is whatever was typed or uploaded, and the cleaner is
 * the one place that decides what may leave. Tags are filled first, with
 * escaped values, so a value landing inside an href is checked as a URL.
 */
function html(block: HtmlBlock & Block, options: RenderOptions): string {
  const cleaned = cleanHtml(fillHtmlTags(block.html, options.values), {
    rewriteLink: (url) => href(url, options),
  });
  if (cleaned.html.trim()) return cleaned.html;
  return options.editing
    ? placeholder("Custom HTML", "center", options)
    : "";
}

function container(block: ContainerBlock & Block, theme: EmailTheme, options: RenderOptions): string {
  const columns = block.columns === 2 ? 2 : 1;
  const widths = columns === 2 ? [block.leftWidth, 100 - block.leftWidth] : [100];

  const cells = widths
    .map((width, index) => {
      const children = block.children[index] ?? [];
      const inner = children.length
        ? `<table role="presentation" cellpadding="0" cellspacing="0" border="0" width="100%">` +
          children.map((child) => renderBlock(child, theme, options)).join("") +
          `</table>`
        : `<div style="padding:18px 0;font-family:Arial,sans-serif;font-size:12px;` +
          `color:#a5a29b;text-align:center;">Empty column</div>`;

      const hooks = options.editing
        ? ` data-column-of="${block.id}" data-column="${index}"`
        : "";

      return (
        `<td class="col" width="${width}%" valign="${block.verticalAlign}"${hooks} ` +
        `style="width:${width}%;vertical-align:${block.verticalAlign};">${inner}</td>`
      );
    })
    .join("");

  return (
    `<table role="presentation" cellpadding="0" cellspacing="0" border="0" width="100%">` +
    `<tr>${cells}</tr></table>`
  );
}

/* ------------------------------------------------------------ dispatch -- */

function body(block: Block, theme: EmailTheme, options: RenderOptions): string {
  switch (block.kind) {
    case "headline":
      return headline(block, theme, options);
    case "paragraph":
      return paragraph(block, theme, options);
    case "button":
      return button(block, theme, options);
    case "image":
      return image(block, options);
    case "logo":
      return logo(block, options);
    case "separator":
      return separator(block, options);
    case "social":
      return social(block, theme, options);
    case "menu":
      return menu(block, theme, options);
    case "product":
      return product(block, theme, options);
    case "video":
      return video(block, theme, options);
    case "timer":
      return timer(block, theme, options);
    case "html":
      return html(block, options);
    case "container":
      return container(block, theme, options);
  }
}

function renderBlock(block: Block, theme: EmailTheme, options: RenderOptions): string {
  return cell(block, body(block, theme, options), options.mode ?? "light", options.editing);
}

/* --------------------------------------------------------- plain text -- */

/**
 * The text/plain part, from the same tree.
 *
 * Not an afterthought: a message with no text part is scored as spam by
 * every filter worth the name, and some corporate gateways strip HTML
 * outright and deliver only this.
 */
function blockText(block: Block, options: RenderOptions): string[] {
  const lines: string[] = [];
  const say = (value: string) => {
    const trimmed = plain(value, options).trim();
    if (trimmed) lines.push(trimmed);
  };

  switch (block.kind) {
    case "headline":
      say(block.text);
      break;
    case "paragraph":
      say(block.text);
      break;
    case "button":
      if (block.label.trim()) {
        lines.push(`${plain(block.label, options).trim()}: ${block.href.trim() || "(no link)"}`);
      }
      break;
    case "image":
      if (block.alt.trim()) lines.push(`[${plain(block.alt, options).trim()}]`);
      break;
    case "logo":
      break;
    case "separator":
      lines.push("—");
      break;
    case "social":
      for (const link of block.links) {
        if (link.href.trim()) lines.push(`${SOCIAL_LABELS[link.network]}: ${link.href.trim()}`);
      }
      break;
    case "menu":
      for (const item of block.items) {
        if (item.label.trim()) {
          lines.push(`${plain(item.label, options).trim()}: ${item.href.trim() || "(no link)"}`);
        }
      }
      break;
    case "product":
      say(block.title);
      say(block.description);
      say(block.price);
      if (block.href.trim()) lines.push(block.href.trim());
      break;
    case "video":
      if (block.href.trim()) lines.push(`${plain(block.alt, options).trim()}: ${block.href.trim()}`);
      break;
    case "timer": {
      const when = new Date(block.deadline);
      const readable = Number.isNaN(when.getTime()) ? "" : when.toISOString().slice(0, 10);
      lines.push(`${plain(block.label, options).trim()} ${readable}`.trim());
      break;
    }
    case "html": {
      const words = htmlToText(fillHtmlTags(block.html, options.values));
      if (words) lines.push(words);
      break;
    }
    case "container":
      for (const column of block.children) {
        for (const child of column) lines.push(...blockText(child, options));
      }
      break;
  }

  return lines;
}

/* --------------------------------------------------------------- head -- */

/**
 * The two rule sets that cannot be inline.
 *
 * Both are overrides. An email that loses this block entirely is still
 * correct — light palette, desktop widths — which is why it is safe to put
 * them here and nowhere else.
 */
function styles(document: EmailDocument): string {
  const { theme } = document;

  const darkRules: string[] = [
    `body, .page { background-color:${theme.darkPageBackground} !important; }`,
    `.content { background-color:${theme.darkContentBackground} !important; }`,
  ];

  for (const block of iterate(document.blocks)) {
    if (block.style.darkBackground) {
      darkRules.push(
        `.blkc-${block.id} { background-color:${block.style.darkBackground} !important; }`,
      );
    }
    const dark = darkTextOf(block);
    if (dark) darkRules.push(`.tx-${block.id} { color:${dark} !important; }`);
    if (block.kind === "product") {
      darkRules.push(
        `.pt-${block.id} { color:${theme.darkTextColor} !important; }`,
        `.pd-${block.id} { color:${theme.darkTextColor} !important; opacity:0.8; }`,
      );
    }
    if (block.kind === "separator" && block.darkColor) {
      darkRules.push(`.sep-${block.id} { border-top-color:${block.darkColor} !important; }`);
    }
  }

  return (
    `@media (prefers-color-scheme: dark){` +
    darkRules.join("") +
    `}` +
    `@media only screen and (max-width:600px){` +
    `.col{display:block !important;width:100% !important;}` +
    `.content{width:100% !important;}` +
    `.only-desktop{display:none !important;max-height:0 !important;overflow:hidden !important;}` +
    `}` +
    `.only-mobile{display:none;}` +
    `@media only screen and (max-width:600px){.only-mobile{display:table-row !important;}}` +
    ownStyles(document)
  );
}

/**
 * The stylesheets imported emails brought with them — each Custom HTML
 * block's <style> blocks and CSS box — outside the dark-mode query, exactly
 * as they were written to apply. Separate so a thumbnail can show an
 * imported email styled without also taking our dark-mode rules.
 */
export function ownStyles(document: EmailDocument): string {
  const sheets: string[] = [];
  for (const block of iterate(document.blocks)) {
    if (block.kind !== "html") continue;
    const sheet = [cleanHtml(block.html).css, cleanCss(block.css ?? "")].filter((part) => part.trim());
    if (sheet.length) sheets.push(sheet.join("\n"));
  }
  return sheets.join("\n");
}

function darkTextOf(block: Block): string | undefined {
  switch (block.kind) {
    case "headline":
    case "paragraph":
    case "menu":
    case "timer":
      return block.darkColor;
    default:
      return undefined;
  }
}

function* iterate(blocks: Block[]): Generator<Block> {
  for (const block of blocks) {
    yield block;
    if (block.kind === "container") {
      for (const column of block.children) yield* iterate(column);
    }
  }
}

/* ------------------------------------------------------------- the API -- */

export function renderDocument(
  document: EmailDocument,
  options: RenderOptions = {},
): RenderedEmail {
  const { theme } = document;
  const mode = options.mode ?? "light";

  const rows = document.blocks.map((block) => renderBlock(block, theme, options)).join("");

  const background =
    mode === "dark" ? theme.darkContentBackground : theme.contentBackground;

  const content =
    `<table role="presentation" class="content" cellpadding="0" cellspacing="0" border="0" ` +
    `width="${theme.contentWidth}" align="center" ` +
    `style="width:${px(theme.contentWidth)};max-width:100%;margin:0 auto;` +
    `background-color:${background};border-collapse:collapse;">` +
    (rows ||
      `<tr><td style="padding:48px 24px;font-family:${theme.fontFamily};font-size:14px;` +
        `color:#8a8780;text-align:center;">This email has no content yet.</td></tr>`) +
    `</table>`;

  const lines: string[] = [];
  for (const block of document.blocks) lines.push(...blockText(block, options));

  return { content, styles: styles(document), text: lines.join("\n\n") };
}

/** Every link in the document, for the composer's link list and the report. */
export function documentLinks(document: EmailDocument): string[] {
  const found = new Set<string>();

  const add = (value: string | undefined) => {
    const target = (value ?? "").trim();
    if (target && isSafeLinkTarget(target)) found.add(target);
  };

  for (const block of iterate(document.blocks)) {
    switch (block.kind) {
      case "button":
        add(block.href);
        break;
      case "image":
      case "logo":
        add(block.href);
        break;
      case "video":
        add(block.href);
        break;
      case "product":
        add(block.href);
        break;
      case "menu":
        for (const item of block.items) add(item.href);
        break;
      case "social":
        for (const link of block.links) add(link.href);
        break;
      case "paragraph":
        for (const match of block.text.matchAll(URL_PATTERN)) add(match[0]);
        break;
      case "html":
        for (const link of htmlLinks(block.html)) add(link);
        break;
      default:
        break;
    }
  }

  return [...found];
}

/** Every merge tag used anywhere in the document, for the coverage warning. */
export function documentText(document: EmailDocument): string {
  const parts: string[] = [];

  for (const block of iterate(document.blocks)) {
    switch (block.kind) {
      case "headline":
      case "paragraph":
        parts.push(block.text);
        break;
      case "button":
        parts.push(block.label);
        break;
      case "timer":
        parts.push(block.label);
        break;
      case "product":
        parts.push(block.title, block.description, block.price, block.buttonLabel);
        break;
      case "image":
      case "logo":
      case "video":
        parts.push(block.alt);
        break;
      case "menu":
        for (const item of block.items) parts.push(item.label);
        break;
      case "html":
        parts.push(block.html);
        break;
      default:
        break;
    }
  }

  return parts.join("\n");
}
