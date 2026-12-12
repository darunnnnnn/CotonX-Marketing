/**
 * Ready-made headers and starting layouts.
 *
 * The reference tool offers these as a strip of thumbnails, and the reason is
 * worth keeping: the header is the part everybody needs, nobody enjoys
 * building, and most people get subtly wrong — a logo at the wrong size,
 * padding that collapses on a phone, a dark bar with text that vanishes in
 * dark mode. Each one below is a correct answer to that, ready to edit.
 *
 * They are functions, not constants, because every block carries a generated
 * id. Sharing one frozen object between two inserts would produce two blocks
 * with the same id, and editing either would edit both.
 */

import {
  createBlock,
  defaultTheme,
  evenSpacing,
  newBlockId,
} from "./blocks";
import type { Block, EmailDocument, EmailTheme, MenuBlock, SocialBlock } from "./blocks";
import { TEXTILE_TEMPLATES } from "./textileTemplates";

export type HeaderTemplate = {
  id: string;
  label: string;
  /** Drawn in the picker: a tiny abstract of the layout. */
  preview: "logo-center" | "logo-left" | "menu-center" | "menu-split" | "menu-social" | "dark-center" | "dark-left";
  build: (theme: EmailTheme) => Block[];
};

const logo = (theme: EmailTheme, align: "left" | "center", dark: boolean): Block => {
  const block = createBlock("logo", theme);
  if (block.kind !== "logo") throw new Error("unreachable");
  return {
    ...block,
    align,
    style: {
      ...block.style,
      padding: evenSpacing(22, 24),
      ...(dark ? { background: "#1c1c22", darkBackground: "#101014" } : {}),
    },
  };
};

const menu = (theme: EmailTheme, align: "left" | "center" | "right", dark: boolean): Block => {
  const block = createBlock("menu", theme) as MenuBlock & Block;
  return {
    ...block,
    align,
    color: dark ? "#f2f1ee" : theme.textColor,
    darkColor: "#f2f1ee",
    style: {
      ...block.style,
      padding: evenSpacing(14, 24),
      ...(dark ? { background: "#1c1c22", darkBackground: "#101014" } : {}),
    },
  };
};

const social = (theme: EmailTheme, align: "left" | "center" | "right"): Block => {
  const block = createBlock("social", theme) as SocialBlock & Block;
  return { ...block, align, size: 28, style: { ...block.style, padding: evenSpacing(14, 24) } };
};

/** A two-column container holding one block in each side. */
const split = (left: Block, right: Block, leftWidth: number): Block => {
  const block = createBlock("container");
  if (block.kind !== "container") throw new Error("unreachable");
  return {
    ...block,
    id: newBlockId(),
    columns: 2,
    leftWidth,
    verticalAlign: "middle",
    children: [[left], [right]],
  };
};

export const HEADER_TEMPLATES: HeaderTemplate[] = [
  {
    id: "logo-center",
    label: "Logo centre",
    preview: "logo-center",
    build: (theme) => [logo(theme, "center", false)],
  },
  {
    id: "logo-left",
    label: "Logo left",
    preview: "logo-left",
    build: (theme) => [logo(theme, "left", false)],
  },
  {
    id: "menu-center",
    label: "Menu centre, light",
    preview: "menu-center",
    build: (theme) => [logo(theme, "center", false), menu(theme, "center", false)],
  },
  {
    id: "menu-split",
    label: "Logo and menu, 1:2",
    preview: "menu-split",
    build: (theme) => [
      split(logo(theme, "left", false), menu(theme, "right", false), 34),
    ],
  },
  {
    id: "menu-social",
    label: "Menu and social, 1:2",
    preview: "menu-social",
    build: (theme) => [
      split(logo(theme, "left", false), menu(theme, "right", false), 34),
      social(theme, "center"),
    ],
  },
  {
    id: "dark-center",
    label: "Logo dark, centre",
    preview: "dark-center",
    build: (theme) => [logo(theme, "center", true)],
  },
  {
    id: "dark-left",
    label: "Logo dark, left",
    preview: "dark-left",
    build: (theme) => [logo(theme, "left", true), menu(theme, "left", true)],
  },
];

/* -------------------------------------------------------- whole emails -- */

export type StarterTemplate = {
  id: string;
  label: string;
  description: string;
  /** A suggested subject line, used when the broadcast has none yet. */
  subject?: string;
  build: () => EmailDocument;
};

const paragraph = (theme: EmailTheme, text: string, align: "left" | "center" = "left"): Block => {
  const block = createBlock("paragraph", theme);
  if (block.kind !== "paragraph") throw new Error("unreachable");
  return {
    ...block,
    text,
    align,
    darkColor: theme.darkTextColor,
    style: { ...block.style, padding: evenSpacing(10, 28) },
  };
};

export const STARTER_TEMPLATES: StarterTemplate[] = [
  {
    id: "blank",
    label: "Blank",
    description: "An empty canvas.",
    build: () => ({ version: 1, theme: defaultTheme(), blocks: [] }),
  },
  ...TEXTILE_TEMPLATES,
  {
    id: "plain-letter",
    label: "Plain letter",
    description: "Text only — the format that gets read and gets through filters.",
    build: () => {
      const theme = defaultTheme();
      return {
        version: 1,
        theme,
        blocks: [
          paragraph(
            theme,
            "Hi {{first_name}},\n\nI am writing from Cotonex about {{top_interest}}.\n\n" +
              "Best regards,\n{{sender_name}}",
          ),
        ],
      };
    },
  },
];
