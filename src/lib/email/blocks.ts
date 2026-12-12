/**
 * The block model for the email designer.
 *
 * An email is a tree of blocks with a document-level theme. This module is
 * the data; `render.ts` turns it into the HTML that leaves the building, and
 * the builder UI edits it. Nothing here knows about React or the DOM, so the
 * same document renders identically in the preview pane, in the test send and
 * in the real send — which is the only way a designer tool is trustworthy.
 *
 * Two constraints shape every type below, and both come from email rather
 * than from the web:
 *
 *   1. **Styling is per block, inline, and limited.** Mail clients strip
 *      stylesheets, ignore flexbox and grid, and disagree about almost
 *      everything else. So a block carries its own spacing, background,
 *      border and alignment as plain values, and the renderer turns them into
 *      inline styles on table cells. There is no cascade to inherit from and
 *      no class to share, deliberately: what you see on the block is what
 *      ships.
 *
 *   2. **Nothing executes.** No scripts, no form posts, no live countdown.
 *      Where a web page would animate, an email shows a fact — which is why
 *      `timer` carries a deadline it prints rather than a clock it runs.
 */

export type BlockId = string;

/* ----------------------------------------------------------- primitives -- */

export type Align = "left" | "center" | "right";

/** Which devices a block appears on. Mail clients honour this via media query. */
export type Visibility = "all" | "desktop" | "mobile";

/**
 * Spacing inside a block's cell, in pixels.
 *
 * Padding rather than margin throughout: Outlook's rendering engine ignores
 * margin on table cells, and every block here is a table cell.
 */
export type Spacing = {
  top: number;
  right: number;
  bottom: number;
  left: number;
};

export type Border = {
  width: number;
  style: "solid" | "dashed" | "dotted";
  color: string;
  /** Corner radius. Ignored by Outlook, which squares them off harmlessly. */
  radius: number;
};

/**
 * What every block has, whatever its kind.
 *
 * `darkBackground` and `darkText` are separate values rather than a computed
 * inversion. An automatic inversion turns a brand colour into a muddy
 * near-black that nobody chose; letting the designer pick the dark pair means
 * the dark-mode preview shows a decision rather than a guess.
 */
export type BlockStyle = {
  padding: Spacing;
  background?: string;
  darkBackground?: string;
  border: Border;
  visibility: Visibility;
};

export const noSpacing = (): Spacing => ({ top: 0, right: 0, bottom: 0, left: 0 });

export const evenSpacing = (vertical: number, horizontal: number): Spacing => ({
  top: vertical,
  right: horizontal,
  bottom: vertical,
  left: horizontal,
});

export const noBorder = (): Border => ({ width: 0, style: "solid", color: "#e3e3e0", radius: 0 });

export const defaultStyle = (): BlockStyle => ({
  padding: evenSpacing(12, 24),
  border: noBorder(),
  visibility: "all",
});

/* --------------------------------------------------------------- blocks -- */

export type HeadlineBlock = {
  kind: "headline";
  /** h1–h3. Real heading tags, because screen readers and Gmail's reader mode use them. */
  level: 1 | 2 | 3;
  text: string;
  fontSize: number;
  color: string;
  darkColor?: string;
  align: Align;
  bold: boolean;
  italic: boolean;
  underline: boolean;
  lineHeight: number;
};

export type ParagraphBlock = {
  kind: "paragraph";
  /** Plain text. Blank lines become paragraphs; single newlines become breaks. */
  text: string;
  fontSize: number;
  color: string;
  darkColor?: string;
  align: Align;
  lineHeight: number;
  /** Colour for links found in the text, and for the link style panel. */
  linkColor: string;
};

export type ButtonBlock = {
  kind: "button";
  label: string;
  href: string;
  background: string;
  color: string;
  fontSize: number;
  bold: boolean;
  radius: number;
  paddingX: number;
  paddingY: number;
  align: Align;
  fullWidth: boolean;
};

export type ImageBlock = {
  kind: "image";
  src: string;
  /** Never optional in the UI: an image with no alt text is invisible to a
      reader whose client blocks images, which is most of them by default. */
  alt: string;
  href?: string;
  /** Percentage of the content width, 10–100. */
  width: number;
  align: Align;
  radius: number;
};

export type LogoBlock = {
  kind: "logo";
  src: string;
  alt: string;
  href?: string;
  /** Pixels, not a percentage: a logo has a size it is meant to be seen at. */
  width: number;
  align: Align;
};

export type SeparatorBlock = {
  kind: "separator";
  thickness: number;
  color: string;
  darkColor?: string;
  /* Named `lineStyle`, not `style`: every block already has a `style` holding
     its padding, background and border, and a second meaning for that name
     silently collapsed the two when the types were intersected. The rule
     rendered with a five-character string where its BlockStyle should have
     been, and only a render of a whole template caught it. */
  lineStyle: "solid" | "dashed" | "dotted";
  /** Percentage of the content width. */
  width: number;
  align: Align;
};

export type SocialNetwork =
  | "whatsapp"
  | "instagram"
  | "linkedin"
  | "facebook"
  | "x"
  | "youtube"
  | "email"
  | "website";

export const SOCIAL_LABELS: Record<SocialNetwork, string> = {
  whatsapp: "WhatsApp",
  instagram: "Instagram",
  linkedin: "LinkedIn",
  facebook: "Facebook",
  x: "X",
  youtube: "YouTube",
  email: "Email",
  website: "Website",
};

export type SocialLink = { network: SocialNetwork; href: string };

export type SocialBlock = {
  kind: "social";
  links: SocialLink[];
  size: number;
  gap: number;
  align: Align;
  /** Icons are drawn as lettered discs, so they need their own two colours. */
  iconBackground: string;
  iconColor: string;
};

export type MenuItem = { label: string; href: string };

export type MenuBlock = {
  kind: "menu";
  items: MenuItem[];
  fontSize: number;
  color: string;
  darkColor?: string;
  gap: number;
  align: Align;
  bold: boolean;
};

export type ProductBlock = {
  kind: "product";
  image: string;
  alt: string;
  title: string;
  description: string;
  price: string;
  buttonLabel: string;
  href: string;
  titleColor: string;
  textColor: string;
  buttonBackground: string;
  buttonColor: string;
  align: Align;
};

export type VideoBlock = {
  kind: "video";
  /** The poster frame. Mail clients do not play video, so this is a link. */
  thumbnail: string;
  alt: string;
  href: string;
  width: number;
  align: Align;
  /** Draws a play triangle over the poster, so it reads as a video. */
  playButton: boolean;
  playButtonColor: string;
};

export type TimerBlock = {
  kind: "timer";
  /** ISO 8601. Printed as a deadline — see the note in render.ts. */
  deadline: string;
  label: string;
  color: string;
  darkColor?: string;
  accent: string;
  fontSize: number;
  align: Align;
};

/**
 * An email, or part of one, made somewhere else and brought in as HTML.
 *
 * This is how a design built in Sender, Mailchimp or by hand is reused: the
 * markup goes in as written and the renderer only cleans it — scripts,
 * event handlers and dangerous URLs out, merge tags filled, links tracked —
 * so it still gets the unsubscribe footer and the open and click counts
 * every other email gets. `css` is the source's own stylesheet, carried
 * into the message head, because imported emails often rely on one.
 */
export type HtmlBlock = {
  kind: "html";
  html: string;
  css: string;
};

export type ContainerBlock = {
  kind: "container";
  /** 1 or 2. Two columns stack on mobile, which is the only sane behaviour. */
  columns: 1 | 2;
  /** One list per column. */
  children: Block[][];
  /** Split for two columns, as a percentage for the left one. */
  leftWidth: number;
  verticalAlign: "top" | "middle" | "bottom";
};

export type BlockBody =
  | HeadlineBlock
  | ParagraphBlock
  | ButtonBlock
  | ImageBlock
  | LogoBlock
  | SeparatorBlock
  | SocialBlock
  | MenuBlock
  | ProductBlock
  | VideoBlock
  | TimerBlock
  | HtmlBlock
  | ContainerBlock;

export type BlockKind = BlockBody["kind"];

export type Block = BlockBody & {
  id: BlockId;
  style: BlockStyle;
};

/* ------------------------------------------------------------- document -- */

/**
 * Page-level settings.
 *
 * `contentWidth` is 600 by default because that is the width every mail
 * client has agreed on for twenty years; the builder's 1200px view is a zoom
 * level, not a content width.
 */
export type EmailTheme = {
  pageBackground: string;
  darkPageBackground: string;
  contentBackground: string;
  darkContentBackground: string;
  contentWidth: number;
  fontFamily: string;
  textColor: string;
  darkTextColor: string;
  linkColor: string;
  darkLinkColor: string;
};

export type EmailDocument = {
  version: 1;
  theme: EmailTheme;
  blocks: Block[];
};

export const DEFAULT_FONT =
  "-apple-system, BlinkMacSystemFont, 'Segoe UI', Helvetica, Arial, sans-serif";

export const defaultTheme = (): EmailTheme => ({
  pageBackground: "#f4f4f2",
  darkPageBackground: "#16161a",
  contentBackground: "#ffffff",
  darkContentBackground: "#222228",
  contentWidth: 600,
  fontFamily: DEFAULT_FONT,
  textColor: "#1a1a18",
  darkTextColor: "#ececf1",
  linkColor: "#b2531f",
  darkLinkColor: "#f0a373",
});

export const emptyDocument = (): EmailDocument => ({
  version: 1,
  theme: defaultTheme(),
  blocks: [],
});

/* --------------------------------------------------------------- making -- */

let counter = 0;

export const newBlockId = (): BlockId =>
  `b-${Date.now().toString(36)}-${(counter += 1).toString(36)}`;

export const BLOCK_LABELS: Record<BlockKind, string> = {
  container: "Container",
  headline: "Headline",
  paragraph: "Paragraph",
  button: "Button",
  image: "Image",
  logo: "Logo",
  separator: "Separator",
  social: "Social",
  product: "Product",
  menu: "Menu",
  video: "Video",
  timer: "Timer",
  html: "Custom HTML",
};

/** The order the palette shows them in — matching the reference tool. */
export const BLOCK_ORDER: BlockKind[] = [
  "container",
  "headline",
  "paragraph",
  "button",
  "image",
  "logo",
  "separator",
  "social",
  "product",
  "menu",
  "video",
  "timer",
  "html",
];

/**
 * A new block of the given kind, with values that look deliberate on the
 * canvas rather than empty. A block dragged in and left alone must still
 * render as something a person would be willing to send.
 */
export function createBlock(kind: BlockKind, theme = defaultTheme()): Block {
  const base = { id: newBlockId(), style: defaultStyle() };

  switch (kind) {
    case "headline":
      return {
        ...base,
        kind,
        level: 2,
        text: "Your headline here",
        fontSize: 26,
        color: theme.textColor,
        align: "left",
        bold: true,
        italic: false,
        underline: false,
        lineHeight: 1.3,
      };

    case "paragraph":
      return {
        ...base,
        kind,
        text: "Write your message here. Use the field picker to drop in a buyer's name, country or product interests.",
        fontSize: 15,
        color: theme.textColor,
        align: "left",
        lineHeight: 1.6,
        linkColor: theme.linkColor,
      };

    case "button":
      return {
        ...base,
        kind,
        label: "Plan your visit",
        href: "https://cotonex.com",
        background: theme.linkColor,
        color: "#ffffff",
        fontSize: 15,
        bold: true,
        radius: 6,
        paddingX: 26,
        paddingY: 13,
        align: "center",
        fullWidth: false,
      };

    case "image":
      return {
        ...base,
        kind,
        src: "",
        alt: "",
        width: 100,
        align: "center",
        radius: 0,
        style: { ...defaultStyle(), padding: evenSpacing(0, 0) },
      };

    case "logo":
      return {
        ...base,
        kind,
        src: "",
        alt: "Cotonex",
        width: 140,
        align: "center",
        style: { ...defaultStyle(), padding: evenSpacing(24, 24) },
      };

    case "separator":
      return {
        ...base,
        kind,
        thickness: 1,
        color: "#e3e3e0",
        lineStyle: "solid",
        width: 100,
        align: "center",
      };

    case "social":
      return {
        ...base,
        kind,
        links: [
          { network: "whatsapp", href: "" },
          { network: "instagram", href: "" },
        ],
        size: 32,
        gap: 10,
        align: "center",
        iconBackground: "#1a1a18",
        iconColor: "#ffffff",
      };

    case "menu":
      return {
        ...base,
        kind,
        items: [
          { label: "Collections", href: "" },
          { label: "About", href: "" },
          { label: "Contact", href: "" },
        ],
        fontSize: 13,
        color: theme.textColor,
        gap: 18,
        align: "center",
        bold: false,
      };

    case "product":
      return {
        ...base,
        kind,
        image: "",
        alt: "",
        title: "Product name",
        description: "A short line about the product.",
        price: "",
        buttonLabel: "View details",
        href: "",
        titleColor: theme.textColor,
        textColor: "#6b6b66",
        buttonBackground: theme.linkColor,
        buttonColor: "#ffffff",
        align: "left",
      };

    case "video":
      return {
        ...base,
        kind,
        thumbnail: "",
        alt: "Watch the video",
        href: "",
        width: 100,
        align: "center",
        playButton: true,
        playButtonColor: "#ffffff",
      };

    case "timer": {
      const inAWeek = new Date(Date.now() + 7 * 86_400_000);
      return {
        ...base,
        kind,
        deadline: inAWeek.toISOString(),
        label: "Offer ends",
        color: theme.textColor,
        accent: theme.linkColor,
        fontSize: 15,
        align: "center",
      };
    }

    case "html":
      return {
        ...base,
        kind,
        html:
          '<p style="margin:0;font-family:Arial,sans-serif;font-size:15px;line-height:1.6;">' +
          "Paste your own HTML here.</p>",
        css: "",
        style: { ...defaultStyle(), padding: evenSpacing(0, 0) },
      };

    case "container":
      return {
        ...base,
        kind,
        columns: 1,
        children: [[]],
        leftWidth: 50,
        verticalAlign: "top",
        style: { ...defaultStyle(), padding: evenSpacing(8, 0) },
      };
  }
}

/* ------------------------------------------------------------- walking -- */

/**
 * Every block in the tree, parents before children.
 *
 * Used by the merge-field scan and the link extractor, both of which need to
 * see inside containers. Written as a generator so neither has to build an
 * intermediate array of a document that could hold hundreds of blocks.
 */
export function* walk(blocks: Block[]): Generator<Block> {
  for (const block of blocks) {
    yield block;
    if (block.kind === "container") {
      for (const column of block.children) yield* walk(column);
    }
  }
}

/** Finds one block anywhere in the tree. */
export function findBlock(blocks: Block[], id: BlockId): Block | undefined {
  for (const block of walk(blocks)) {
    if (block.id === id) return block;
  }
  return undefined;
}

/**
 * Replaces one block, returning a new tree.
 *
 * Immutable so React sees a changed reference and the undo stack can hold
 * previous documents without copying them defensively.
 */
export function replaceBlock(blocks: Block[], id: BlockId, next: Block): Block[] {
  return blocks.map((block) => {
    if (block.id === id) return next;
    if (block.kind === "container") {
      return { ...block, children: block.children.map((column) => replaceBlock(column, id, next)) };
    }
    return block;
  });
}

/** Removes one block from anywhere in the tree. */
export function removeBlock(blocks: Block[], id: BlockId): Block[] {
  return blocks
    .filter((block) => block.id !== id)
    .map((block) =>
      block.kind === "container"
        ? { ...block, children: block.children.map((column) => removeBlock(column, id)) }
        : block,
    );
}

/**
 * Where a block sits: the list holding it and its index in that list.
 *
 * Insertion and reordering both need this, and both need it to work the same
 * whether the block is at the top level or inside a container column.
 */
export type BlockPath = { columnOf?: BlockId; column: number; index: number };

export function locate(blocks: Block[], id: BlockId): BlockPath | undefined {
  const index = blocks.findIndex((block) => block.id === id);
  if (index !== -1) return { column: 0, index };

  for (const block of blocks) {
    if (block.kind !== "container") continue;
    for (let column = 0; column < block.children.length; column += 1) {
      const inner = block.children[column].findIndex((child) => child.id === id);
      if (inner !== -1) return { columnOf: block.id, column, index: inner };
    }
  }
  return undefined;
}

/** Inserts a block at a path. An index past the end appends. */
export function insertBlock(blocks: Block[], block: Block, at: BlockPath): Block[] {
  if (!at.columnOf) {
    const next = [...blocks];
    next.splice(Math.max(0, Math.min(at.index, next.length)), 0, block);
    return next;
  }

  return blocks.map((candidate) => {
    if (candidate.id !== at.columnOf || candidate.kind !== "container") return candidate;
    const children = candidate.children.map((column, position) => {
      if (position !== at.column) return column;
      const next = [...column];
      next.splice(Math.max(0, Math.min(at.index, next.length)), 0, block);
      return next;
    });
    return { ...candidate, children };
  });
}

/**
 * Moves a block to a new position.
 *
 * Remove-then-insert, with the target index corrected when the block is
 * moving down within the same list: once it is removed, everything after it
 * has shifted up by one, and without the correction a block dragged one
 * place down lands exactly where it started.
 */
export function moveBlock(blocks: Block[], id: BlockId, to: BlockPath): Block[] {
  const block = findBlock(blocks, id);
  if (!block) return blocks;

  /* A container cannot be dropped inside itself: that would detach the whole
     subtree from the document. */
  if (block.kind === "container" && to.columnOf) {
    const inside = findBlock([block], to.columnOf);
    if (inside) return blocks;
  }

  const from = locate(blocks, id);
  const without = removeBlock(blocks, id);

  const sameList = from && from.columnOf === to.columnOf && from.column === to.column;
  const index = sameList && from.index < to.index ? to.index - 1 : to.index;

  return insertBlock(without, block, { ...to, index });
}

/** Deep-copies a block and everything under it, with fresh ids. */
export function duplicateBlock(block: Block): Block {
  if (block.kind === "container") {
    return {
      ...block,
      id: newBlockId(),
      children: block.children.map((column) => column.map(duplicateBlock)),
    };
  }
  return { ...block, id: newBlockId() };
}

/* ------------------------------------------------------------ parsing -- */

/**
 * A stored `design` column, narrowed to a document we are willing to render.
 *
 * Deliberately forgiving about the parts and strict about the shape. The
 * column is jsonb written by an editor that will gain block kinds over time,
 * and a send must not fail because a row carries a block this build has
 * never heard of — those are dropped and the rest of the email goes. What is
 * not negotiable is that the value is an object with a block array: anything
 * else is not a document and is treated as no design at all, which falls
 * back to the plain-text letter.
 */
export function asDocument(value: unknown): EmailDocument | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;

  const candidate = value as Partial<EmailDocument>;
  if (!Array.isArray(candidate.blocks)) return undefined;

  const blocks = candidate.blocks.filter(isBlock).map(normaliseBlock);
  if (blocks.length === 0 && candidate.blocks.length > 0) return undefined;

  return {
    version: 1,
    theme: { ...defaultTheme(), ...(candidate.theme ?? {}) },
    blocks,
  };
}

const KNOWN = new Set<string>(BLOCK_ORDER);

function isBlock(value: unknown): value is Block {
  if (!value || typeof value !== "object") return false;
  const candidate = value as Partial<Block>;
  return typeof candidate.id === "string" && KNOWN.has(String(candidate.kind));
}

/**
 * Fills in anything a stored block is missing.
 *
 * A document written by an older build has no `style.visibility`, and a
 * renderer reading `style.border.width` off `undefined` throws mid-send. The
 * defaults for the block's own kind are merged underneath rather than a
 * generic object, so a restored block keeps sensible values for its type.
 */
function normaliseBlock(block: Block): Block {
  const defaults = createBlock(block.kind);

  const style: BlockStyle = {
    ...defaults.style,
    ...(block.style ?? {}),
    padding: { ...defaults.style.padding, ...(block.style?.padding ?? {}) },
    border: { ...defaults.style.border, ...(block.style?.border ?? {}) },
  };

  const merged = { ...defaults, ...block, id: block.id, style } as Block;

  if (merged.kind === "container") {
    const columns = Array.isArray(merged.children) ? merged.children : [[]];
    return {
      ...merged,
      children: columns.map((column) =>
        (Array.isArray(column) ? column : []).filter(isBlock).map(normaliseBlock),
      ),
    };
  }

  return merged;
}
