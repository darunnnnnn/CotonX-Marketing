import {
  AlignCenter,
  Box,
  Clock,
  Code,
  Heading,
  Image as ImageIcon,
  Layers,
  Link2,
  Minus,
  Play,
  ShoppingBag,
  Square,
  Type,
} from "lucide-react";
import type { LucideIcon } from "lucide-react";
import { BLOCK_LABELS, BLOCK_ORDER } from "../../../lib/email/blocks";
import type { BlockKind, EmailTheme } from "../../../lib/email/blocks";
import { HEADER_TEMPLATES } from "../../../lib/email/templates";
import type { HeaderTemplate } from "../../../lib/email/templates";

const ICONS: Record<BlockKind, LucideIcon> = {
  container: Layers,
  headline: Heading,
  paragraph: Type,
  button: Square,
  image: ImageIcon,
  logo: Box,
  separator: Minus,
  social: Link2,
  product: ShoppingBag,
  menu: AlignCenter,
  video: Play,
  timer: Clock,
  html: Code,
};

type Props = {
  theme: EmailTheme;
  /** Click-to-insert, which appends after the selection. */
  onInsert: (kind: BlockKind) => void;
  onDragStart: (kind: BlockKind) => void;
  onDragEnd: () => void;
  onHeader: (template: HeaderTemplate) => void;
};

/**
 * The block palette and the header strip.
 *
 * Every block can be added two ways on purpose. Dragging is what people
 * expect and what the reference tool does; clicking is what actually works
 * on a trackpad, in a narrow window, and for anyone who finds a long drag
 * awkward. The click path inserts after whatever is selected, which is where
 * a person building a message top to bottom wants it anyway.
 */
export function BlockPalette({ theme, onInsert, onDragStart, onDragEnd, onHeader }: Props) {
  return (
    <div className="palette">
      <div className="palette__section">
        <h3 className="palette__title">Building blocks</h3>
        <div className="palette__grid">
          {BLOCK_ORDER.map((kind) => {
            const Icon = ICONS[kind];
            return (
              <button
                key={kind}
                type="button"
                className="palette__block"
                draggable
                onDragStart={(event) => {
                  event.dataTransfer.effectAllowed = "copy";
                  /* Something has to be set or Firefox cancels the drag; the
                     kind travels in component state, not in here. */
                  event.dataTransfer.setData("text/plain", kind);
                  onDragStart(kind);
                }}
                onDragEnd={onDragEnd}
                onClick={() => onInsert(kind)}
                title={`Add a ${BLOCK_LABELS[kind].toLowerCase()} — drag it in, or click to add it below the selection`}
              >
                <Icon size={17} strokeWidth={1.75} />
                <span>{BLOCK_LABELS[kind]}</span>
              </button>
            );
          })}
        </div>
      </div>

      <div className="palette__section">
        <h3 className="palette__title">Headers</h3>
        <p className="palette__hint">Added at the top. Edit it like any other block.</p>
        <div className="palette__headers">
          {HEADER_TEMPLATES.map((template) => (
            <button
              key={template.id}
              type="button"
              className="palette__header"
              onClick={() => onHeader(template)}
              title={template.label}
            >
              <HeaderSketch kind={template.preview} />
              <span>{template.label}</span>
            </button>
          ))}
        </div>
      </div>

      <p className="palette__hint palette__hint--foot">
        Blocks use the theme&rsquo;s colours ({theme.contentWidth}px wide). Change any of them in
        the panel on the right once a block is selected.
      </p>
    </div>
  );
}

/**
 * A tiny abstract of each header layout.
 *
 * Drawn as divs rather than shipped as seven images: they are five
 * rectangles each, they recolour correctly in dark mode for free, and they
 * cost nothing to load.
 */
function HeaderSketch({ kind }: { kind: HeaderTemplate["preview"] }) {
  const dark = kind.startsWith("dark");

  return (
    <span className={dark ? "sketch sketch--dark" : "sketch"}>
      {(kind === "logo-center" || kind === "dark-center") && <i className="sketch__logo sketch__logo--c" />}
      {(kind === "logo-left" || kind === "dark-left") && <i className="sketch__logo" />}

      {kind === "menu-center" && (
        <>
          <i className="sketch__logo sketch__logo--c" />
          <span className="sketch__row sketch__row--c">
            <i className="sketch__item" />
            <i className="sketch__item" />
            <i className="sketch__item" />
          </span>
        </>
      )}

      {(kind === "menu-split" || kind === "menu-social") && (
        <span className="sketch__row sketch__row--between">
          <i className="sketch__logo sketch__logo--sm" />
          <span className="sketch__row">
            <i className="sketch__item" />
            <i className="sketch__item" />
          </span>
        </span>
      )}

      {kind === "menu-social" && (
        <span className="sketch__row sketch__row--c">
          <i className="sketch__dot" />
          <i className="sketch__dot" />
        </span>
      )}

      {kind === "dark-left" && (
        <span className="sketch__row">
          <i className="sketch__item" />
          <i className="sketch__item" />
        </span>
      )}
    </span>
  );
}
