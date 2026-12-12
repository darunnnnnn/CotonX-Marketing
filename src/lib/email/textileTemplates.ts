/**
 * Five ready-to-send Cotonex campaigns for home-textile buyers.
 *
 * Each is a whole email built from ordinary blocks, so everything in it —
 * text, pictures, colours, buttons, the order of sections — is edited the
 * same way as anything a person drags in themselves. They follow the shapes
 * that already work for Cotonex: the fair invitation, the collection
 * launch, the company introduction, the seasonal range and the follow-up.
 *
 * The photographs are royalty-free stand-ins hosted by Unsplash (hotlinking
 * is how Unsplash asks to be used). They are there so a template looks like
 * an email on first open rather than a page of grey boxes; the intention is
 * that each is swapped for Cotonex's own product shots with the Upload
 * button. Facts that only Cotonex can supply — a hall and stand number, a
 * closing date — are written in square brackets or as an obvious date so
 * they are hard to send by accident.
 */

import { createBlock, defaultTheme } from "./blocks";
import type {
  Block,
  BlockKind,
  BlockStyle,
  EmailDocument,
  EmailTheme,
  Spacing,
} from "./blocks";

/* -------------------------------------------------------------- palette -- */

const INK = "#2a2723";
const MUTED = "#6f6a62";
const WORDMARK = "#9a948a";
const ORANGE = "#e2601f";
const CREAM = "#faf5ee";
const LINE = "#e8e1d6";

const DARK_INK = "#efebe4";
const DARK_MUTED = "#b5afa5";

const FONT = "'Helvetica Neue', Helvetica, Arial, sans-serif";

/** Unsplash stand-ins, cropped server-side to the width an email needs. */
const photo = (id: string, w = 1200, h?: number) =>
  `https://images.unsplash.com/photo-${id}?w=${w}${h ? `&h=${h}` : ""}&fit=crop&auto=format&q=75`;

const PHOTOS = {
  autumn: photo("1477414348463-c0eb7f1359b6", 1200, 620),
  bedroom: photo("1583845112203-29329902332e", 1200, 680),
  bedding: photo("1616627561839-074385245ff6", 600, 440),
  towels: photo("1639298109207-5a9ccc254481", 600, 440),
  kitchen: photo("1556910103-1c02745aae4d", 600, 440),
  baby: photo("1515488042361-ee00e0ddd4e4", 600, 440),
  yarn: photo("1584992236310-6edddc08acff", 1200, 620),
  weaving: photo("1594040226829-7f251ab46d80", 600, 460),
  tote: photo("1544816155-12df9643f363", 600, 460),
  cushion: photo("1629949009765-40fc74c9ec21", 600, 460),
  cushionCard: photo("1629949009765-40fc74c9ec21", 600, 440),
  festive: photo("1512389142860-9c449e58a543", 1200, 620),
  hotelBed: photo("1631049307264-da0ec9d70304", 1200, 640),
};

const ADDRESS = "COTONEX · 182/2C, Poornima Garden, Vennamalai, Karur – 639006, Tamil Nadu, India";
const WEBSITE = "https://cotonex.com";

/* -------------------------------------------------------------- helpers -- */

type BlockOf<K extends BlockKind> = Extract<Block, { kind: K }>;
type Props<K extends BlockKind> = Partial<Omit<BlockOf<K>, "kind" | "id" | "style">>;

const pad = (top: number, right: number, bottom = top, left = right): Spacing => ({
  top,
  right,
  bottom,
  left,
});

/**
 * One block of a kind, with its own values and style laid over the defaults.
 * Every call goes through createBlock, so every block gets a fresh id — two
 * inserts of the same template never share one.
 */
function make<K extends BlockKind>(
  kind: K,
  theme: EmailTheme,
  props: Props<K> = {},
  style: Partial<BlockStyle> = {},
): Block {
  const base = createBlock(kind, theme);
  return { ...base, ...props, style: { ...base.style, ...style } } as Block;
}

const themeWith = (overrides: Partial<EmailTheme> = {}): EmailTheme => ({
  ...defaultTheme(),
  pageBackground: "#f1ece4",
  darkPageBackground: "#141311",
  contentBackground: "#ffffff",
  darkContentBackground: "#1f1d1a",
  fontFamily: FONT,
  textColor: INK,
  darkTextColor: DARK_INK,
  linkColor: ORANGE,
  darkLinkColor: "#f39a68",
  ...overrides,
});

/** The brand name set as text: it survives image blocking, and reads as a logo. */
const wordmark = (theme: EmailTheme, align: "left" | "center" = "center", color = WORDMARK, background?: string) =>
  make(
    "headline",
    theme,
    { level: 3, text: "COTONEX", fontSize: 20, color, darkColor: DARK_MUTED, align, bold: true, italic: true },
    { padding: pad(28, 32, 10), ...(background ? { background, darkBackground: background } : {}) },
  );

const title = (theme: EmailTheme, text: string, size = 28, color = INK, align: "left" | "center" = "center") =>
  make(
    "headline",
    theme,
    { level: 1, text, fontSize: size, color, darkColor: DARK_INK, align, lineHeight: 1.25 },
    { padding: pad(10, 32, 6) },
  );

const subhead = (
  theme: EmailTheme,
  text: string,
  color = INK,
  size = 18,
  padding: Spacing = pad(4, 0),
) =>
  make(
    "headline",
    theme,
    { level: 3, text, fontSize: size, color, darkColor: DARK_INK, align: "left", lineHeight: 1.3 },
    { padding },
  );

const copy = (
  theme: EmailTheme,
  text: string,
  options: { align?: "left" | "center"; size?: number; color?: string; padding?: Spacing } = {},
) =>
  make(
    "paragraph",
    theme,
    {
      text,
      align: options.align ?? "left",
      fontSize: options.size ?? 15,
      color: options.color ?? INK,
      darkColor: options.color === MUTED ? DARK_MUTED : DARK_INK,
      lineHeight: 1.65,
      linkColor: ORANGE,
    },
    { padding: options.padding ?? pad(8, 32) },
  );

/** A text block inside a column — the column already supplies the side margin. */
const columnCopy = (theme: EmailTheme, text: string, color = MUTED, size = 14, padding: Spacing = pad(4, 0)) =>
  copy(theme, text, { size, color, padding });

const picture = (theme: EmailTheme, src: string, alt: string, options: { radius?: number; padding?: Spacing } = {}) =>
  make(
    "image",
    theme,
    { src, alt, width: 100, align: "center", radius: options.radius ?? 0, href: WEBSITE },
    { padding: options.padding ?? pad(8, 0) },
  );

const action = (theme: EmailTheme, label: string, background = ORANGE, href = WEBSITE) =>
  make(
    "button",
    theme,
    { label, href, background, color: "#ffffff", fontSize: 15, bold: true, radius: 4, paddingX: 30, paddingY: 14, align: "center" },
    { padding: pad(20, 32) },
  );

const rule = (theme: EmailTheme) =>
  make("separator", theme, { color: LINE, darkColor: "#3a3631", width: 100 }, { padding: pad(14, 32) });

const footer = (theme: EmailTheme, iconBackground = INK): Block[] => [
  rule(theme),
  copy(theme, ADDRESS, { align: "center", size: 12, color: MUTED, padding: pad(4, 32) }),
  make(
    "social",
    theme,
    {
      /* Only links with an address are sent. WhatsApp and Instagram are left
         empty for Cotonex to fill in, and drop out of the email until then. */
      links: [
        { network: "website", href: WEBSITE },
        { network: "whatsapp", href: "" },
        { network: "instagram", href: "" },
        { network: "linkedin", href: "" },
      ],
      size: 30,
      gap: 10,
      align: "center",
      iconBackground,
      iconColor: "#ffffff",
    },
    { padding: pad(12, 32, 28) },
  ),
];

/** Two columns side by side; they stack on a phone. */
const columns = (
  theme: EmailTheme,
  left: Block[],
  right: Block[],
  options: { leftWidth?: number; background?: string; padding?: Spacing; verticalAlign?: "top" | "middle" } = {},
) =>
  make(
    "container",
    theme,
    { columns: 2, children: [left, right], leftWidth: options.leftWidth ?? 50, verticalAlign: options.verticalAlign ?? "top" },
    {
      padding: options.padding ?? pad(10, 32),
      ...(options.background ? { background: options.background, darkBackground: "#2a2724" } : {}),
    },
  );

const productCard = (
  theme: EmailTheme,
  image: string,
  name: string,
  description: string,
  buttonLabel = "Request samples",
  accent = ORANGE,
) =>
  make(
    "product",
    theme,
    {
      image,
      alt: name,
      title: name,
      description,
      price: "",
      buttonLabel,
      href: WEBSITE,
      titleColor: INK,
      textColor: MUTED,
      buttonBackground: accent,
      buttonColor: "#ffffff",
      align: "left",
    },
    { padding: pad(6, 8) },
  );

/* ------------------------------------------------------------ templates -- */

export type TextileTemplate = {
  id: string;
  label: string;
  description: string;
  /** A suggested subject line, offered when the broadcast has none yet. */
  subject: string;
  build: () => EmailDocument;
};

/** 1. The fair invitation — the shape of the IHGF Delhi mail Cotonex already sends. */
function fairInvitation(): EmailDocument {
  const theme = themeWith();
  return {
    version: 1,
    theme,
    blocks: [
      wordmark(theme),
      title(theme, "Meet COTONEX at IHGF Delhi Fair – Autumn 2026"),
      copy(theme, "Discover our latest Home & Baby Textile Collections", {
        align: "center",
        color: MUTED,
        padding: pad(0, 32, 14),
      }),
      picture(theme, PHOTOS.autumn, "Autumn home textile collection by Cotonex"),
      columns(
        theme,
        [subhead(theme, "When", ORANGE, 13), columnCopy(theme, "13 – 17 October 2026\n10:00 am – 6:00 pm", INK, 15)],
        [
          subhead(theme, "Where", ORANGE, 13),
          columnCopy(theme, "India Expo Centre & Mart, Greater Noida\nHall [  ] · Stand [  ]", INK, 15),
        ],
        { background: CREAM, padding: pad(18, 32) },
      ),
      copy(
        theme,
        "Hi {{first_name}},\n\n" +
          "We would be delighted to welcome you to our stand. Explore our latest collections in kitchen linen, " +
          "bath, bedding and baby textiles — sustainable fabrics developed for today's retail and private-label " +
          "requirements.\n\n" +
          "We'd be happy to meet you personally, present our new developments in {{top_interest}} and discuss " +
          "your upcoming requirements.",
        { padding: pad(22, 32, 4) },
      ),
      action(theme, "PLAN YOUR VISIT"),
      copy(
        theme,
        "Can't make it to Delhi? Just reply to this email and we'll send the new catalogue and arrange samples.",
        { align: "center", size: 13, color: MUTED, padding: pad(0, 40, 10) },
      ),
      ...footer(theme),
    ],
  };
}

/** 2. A new range, shown as four product cards. */
function collectionLaunch(): EmailDocument {
  const theme = themeWith();
  return {
    version: 1,
    theme,
    blocks: [
      wordmark(theme),
      make(
        "menu",
        theme,
        {
          items: [
            { label: "Bedding", href: WEBSITE },
            { label: "Bath", href: WEBSITE },
            { label: "Kitchen", href: WEBSITE },
            { label: "Baby", href: WEBSITE },
          ],
          fontSize: 13,
          color: MUTED,
          darkColor: DARK_MUTED,
          gap: 22,
          align: "center",
        },
        { padding: pad(0, 32, 18) },
      ),
      picture(theme, PHOTOS.bedroom, "Natural cotton bedding in a sunlit bedroom", { padding: pad(0, 0) }),
      title(theme, "Something fresh for your collection", 30),
      copy(
        theme,
        "Hi {{first_name}}, our new season range is ready to sample — natural cottons, soft washed finishes " +
          "and colours chosen with our retail partners in mind.",
        { align: "center", color: MUTED, padding: pad(0, 40, 16) },
      ),
      columns(
        theme,
        [productCard(theme, PHOTOS.bedding, "Washed cotton bedding", "Duvet covers, sheets and pillowcases in percale and stonewashed cotton.")],
        [productCard(theme, PHOTOS.towels, "Terry & waffle towels", "Plush terry, quick-dry waffle and hammam towels in seasonal colours.")],
        { padding: pad(4, 24) },
      ),
      columns(
        theme,
        [productCard(theme, PHOTOS.kitchen, "Kitchen linen", "Aprons, tea towels, oven gloves and pot holders in coordinated prints.")],
        [productCard(theme, PHOTOS.baby, "Baby textiles", "Muslin swaddles, cellular blankets and hooded towels in soft cotton.")],
        { padding: pad(4, 24) },
      ),
      action(theme, "REQUEST THE FULL CATALOGUE"),
      copy(theme, "Every piece is available in your own designs, labels and packaging.", {
        align: "center",
        size: 13,
        color: MUTED,
        padding: pad(0, 40, 10),
      }),
      ...footer(theme),
    ],
  };
}

/** 3. Who Cotonex is — for a cold introduction to a new buyer. */
function companyProfile(): EmailDocument {
  const theme = themeWith();

  const feature = (image: string, alt: string, heading: string, body: string, imageFirst: boolean) => {
    const pictureSide = [picture(theme, image, alt, { radius: 4, padding: pad(4, 0) })];
    /* Columns have no gap of their own, so the text keeps 20px clear of the
       picture on whichever side the picture is. */
    const gutter = imageFirst ? pad(4, 0, 4, 20) : pad(4, 20, 4, 0);
    const textSide = [subhead(theme, heading, INK, 18, gutter), columnCopy(theme, body, MUTED, 14, gutter)];
    return columns(theme, imageFirst ? pictureSide : textSide, imageFirst ? textSide : pictureSide, {
      verticalAlign: "middle",
      padding: pad(12, 32),
    });
  };

  return {
    version: 1,
    theme,
    blocks: [
      wordmark(theme),
      picture(theme, PHOTOS.yarn, "Cotton yarn ready for weaving", { padding: pad(6, 0) }),
      title(theme, "35+ years of home textile manufacturing"),
      copy(
        theme,
        "Hi {{first_name}},\n\n" +
          "From yarn to finished, packed product, COTONEX has been making home textiles in Karur — India's " +
          "home-textile capital — for more than 35 years. Here is a short look at what working with us is like.",
      ),
      columns(
        theme,
        [
          make("headline", theme, { level: 2, text: "35+", fontSize: 36, color: ORANGE, align: "center" }, { padding: pad(0, 0, 0) }),
          copy(theme, "years making home textiles", { align: "center", size: 13, color: MUTED, padding: pad(0, 8) }),
        ],
        [
          make("headline", theme, { level: 2, text: "Karur", fontSize: 36, color: ORANGE, align: "center" }, { padding: pad(0, 0, 0) }),
          copy(theme, "India's home-textile hub, where we weave, stitch and pack", {
            align: "center",
            size: 13,
            color: MUTED,
            padding: pad(0, 8),
          }),
        ],
        { background: CREAM, padding: pad(22, 32), verticalAlign: "middle" },
      ),
      feature(
        PHOTOS.weaving,
        "Hand-finished woven textiles",
        "Made under one roof",
        "Weaving, processing, stitching and packing in our own facilities — so quality and timelines stay in our hands.",
        true,
      ),
      feature(
        PHOTOS.tote,
        "Cotton tote bag made to a buyer's specification",
        "Built for private label",
        "Your designs, your labels, your packaging. We develop to your specification and turn samples around quickly.",
        false,
      ),
      feature(
        PHOTOS.cushion,
        "Cushion and knitted throw",
        "Certified and audited",
        "Our certificates and audit reports are ready to share — just reply and we'll send the full set.",
        true,
      ),
      action(theme, "REQUEST OUR COMPANY PROFILE"),
      ...footer(theme),
    ],
  };
}

/** 4. A seasonal range with a deadline, in festive colours. */
function festiveCollection(): EmailDocument {
  const GREEN = "#17382d";
  const RED = "#b3261e";
  const theme = themeWith({ pageBackground: "#e9e4d8" });

  return {
    version: 1,
    theme,
    blocks: [
      wordmark(theme, "center", "#e8dcc4", GREEN),
      make(
        "paragraph",
        theme,
        {
          text: "CHRISTMAS 2027 · DEVELOPMENT NOW OPEN",
          align: "center",
          fontSize: 12,
          color: "#c9b98f",
          darkColor: "#c9b98f",
          lineHeight: 1.4,
          linkColor: "#c9b98f",
        },
        { padding: pad(0, 32, 22), background: GREEN, darkBackground: GREEN },
      ),
      picture(theme, PHOTOS.festive, "Festive greenery and berries", { padding: pad(0, 0) }),
      title(theme, "Christmas 2027 is closer than it looks", 28, GREEN),
      copy(
        theme,
        "Hi {{first_name}},\n\n" +
          "Retail Christmas ranges are set a year ahead — and our festive development window is open now. " +
          "Choose from new jacquards, Christmas prints and gift-ready sets, or bring us your own artwork and " +
          "we'll develop it for {{company_name}}.",
      ),
      columns(
        theme,
        [productCard(theme, PHOTOS.cushionCard, "Cushions & throws", "Jacquard and printed cushion covers with knitted throws in seasonal colours.", "See the range", RED)],
        [productCard(theme, PHOTOS.kitchen, "Gift-ready kitchen sets", "Apron, oven glove and tea towel sets — boxed and ready for the shelf.", "See the range", RED)],
        { padding: pad(6, 24) },
      ),
      make(
        "timer",
        theme,
        {
          deadline: "2027-01-31T12:00:00.000Z",
          label: "Sampling window for Christmas 2027 closes",
          color: GREEN,
          darkColor: DARK_INK,
          accent: RED,
          fontSize: 15,
          align: "center",
        },
        { padding: pad(18, 32, 4), background: CREAM, darkBackground: "#2a2724" },
      ),
      make(
        "paragraph",
        theme,
        {
          text: "Book a slot before then to receive samples in time for your range reviews.",
          align: "center",
          fontSize: 13,
          color: MUTED,
          darkColor: DARK_MUTED,
          lineHeight: 1.5,
          linkColor: RED,
        },
        { padding: pad(0, 32, 18), background: CREAM, darkBackground: "#2a2724" },
      ),
      action(theme, "BOOK A DEVELOPMENT SLOT", RED),
      ...footer(theme, GREEN),
    ],
  };
}

/** 5. After a meeting or a fair — a personal note that asks for one thing. */
function followUp(): EmailDocument {
  const theme = themeWith({ pageBackground: "#f4f2ee" });
  return {
    version: 1,
    theme,
    blocks: [
      wordmark(theme, "left"),
      copy(
        theme,
        "Hi {{first_name}},\n\n" +
          "Thank you for taking the time to visit the COTONEX stand — it was a pleasure to meet you and to learn " +
          "more about what {{company_name}} is planning for the coming season.\n\n" +
          "As promised, here is what happens next on our side:",
        { padding: pad(12, 32, 4) },
      ),
      copy(
        theme,
        "•  Our catalogue and price list for {{top_interest}}\n" +
          "•  Samples of the pieces you picked, dispatched as soon as you confirm\n" +
          "•  A development calendar for your next season",
        { padding: pad(4, 40, 8) },
      ),
      picture(theme, PHOTOS.hotelBed, "Cotonex bed linen in a hotel room", { radius: 6, padding: pad(10, 32) }),
      action(theme, "CONFIRM YOUR SAMPLES"),
      copy(
        theme,
        "If it is easier, just reply to this email or message me on WhatsApp — whichever suits you.\n\n" +
          "Warm regards,\n{{sender_name}}\nCOTONEX",
        { padding: pad(4, 32, 16) },
      ),
      ...footer(theme),
    ],
  };
}

export const TEXTILE_TEMPLATES: TextileTemplate[] = [
  {
    id: "fair-invitation",
    label: "Trade fair invitation",
    description: "Invite buyers to your stand: dates, venue, hero image and a Plan your visit button.",
    subject: "Meet COTONEX at IHGF Delhi Fair – Autumn 2026",
    build: fairInvitation,
  },
  {
    id: "collection-launch",
    label: "New collection launch",
    description: "Hero image and four product cards — bedding, bath, kitchen and baby.",
    subject: "Something fresh for your collection",
    build: collectionLaunch,
  },
  {
    id: "company-profile",
    label: "Company introduction",
    description: "35+ years of manufacturing, in figures and three picture-and-text rows.",
    subject: "35+ years of home textile manufacturing – COTONEX",
    build: companyProfile,
  },
  {
    id: "festive-collection",
    label: "Seasonal / festive range",
    description: "Christmas colours, two product cards and a sampling deadline.",
    subject: "Christmas 2027: our festive development window is open",
    build: festiveCollection,
  },
  {
    id: "follow-up",
    label: "After-fair follow-up",
    description: "A personal thank-you with next steps, one picture and one button.",
    subject: "Great meeting you, {{first_name}} – next steps from COTONEX",
    build: followUp,
  },
];
