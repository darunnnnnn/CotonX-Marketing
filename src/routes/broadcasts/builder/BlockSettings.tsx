import { useRef, useState } from "react";
import { AlignCenter, AlignLeft, AlignRight, Plus, Trash2, Upload } from "lucide-react";
import { uploadEmailImage } from "../../../lib/email/upload";
import { BLOCK_LABELS, SOCIAL_LABELS } from "../../../lib/email/blocks";
import type {
  Align,
  Block,
  BlockStyle,
  SocialNetwork,
  Spacing,
  Visibility,
} from "../../../lib/email/blocks";

type Props = {
  block: Block;
  onChange: (next: Block) => void;
};

/* -------------------------------------------------------------- controls -- */

function Row({ label, children, hint }: { label: string; children: React.ReactNode; hint?: string }) {
  return (
    <label className="ctl">
      <span className="ctl__label">{label}</span>
      <span className="ctl__body">{children}</span>
      {hint && <span className="ctl__hint">{hint}</span>}
    </label>
  );
}

function Text({
  value,
  onChange,
  placeholder,
}: {
  value: string;
  onChange: (value: string) => void;
  placeholder?: string;
}) {
  return (
    <input
      className="ctl__input"
      value={value}
      placeholder={placeholder}
      onChange={(event) => onChange(event.target.value)}
    />
  );
}

/**
 * A picture: upload one, or paste a URL. Either way the block stores a URL,
 * because that is all an email can carry.
 *
 * A div rather than a Row's label: a label forwards clicks to its first
 * control, and here there are three.
 */
function ImageSource({
  label,
  value,
  onChange,
  hint,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  hint?: string;
}) {
  const input = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | undefined>();

  const upload = async (file: File | undefined) => {
    if (!file) return;
    setBusy(true);
    setError(undefined);
    try {
      onChange(await uploadEmailImage(file));
    } catch (problem) {
      setError(problem instanceof Error ? problem.message : String(problem));
    } finally {
      setBusy(false);
      if (input.current) input.current.value = "";
    }
  };

  return (
    <div className="ctl">
      <span className="ctl__label">{label}</span>
      <span className="ctl__body ctl__image">
        {value.trim() && <img className="ctl__imagepreview" src={value} alt="" />}
        <button
          type="button"
          className="ctl__upload"
          disabled={busy}
          onClick={() => input.current?.click()}
        >
          <Upload size={14} strokeWidth={2} />
          {busy ? "Uploading…" : value.trim() ? "Replace picture" : "Upload picture"}
        </button>
        <input
          ref={input}
          type="file"
          accept="image/png,image/jpeg,image/gif,image/webp"
          hidden
          onChange={(event) => void upload(event.target.files?.[0])}
        />
        <Text value={value} placeholder="…or paste an image URL" onChange={onChange} />
      </span>
      {error && <span className="ctl__hint ctl__error">{error}</span>}
      <span className="ctl__hint">
        {hint ?? "JPG, PNG, GIF or WebP, up to 5 MB. Pictures are public once uploaded."}
      </span>
    </div>
  );
}

function Area({ value, onChange }: { value: string; onChange: (value: string) => void }) {
  return (
    <textarea
      className="ctl__area"
      value={value}
      rows={5}
      onChange={(event) => onChange(event.target.value)}
    />
  );
}

function Num({
  value,
  onChange,
  min = 0,
  max = 400,
  suffix,
}: {
  value: number;
  onChange: (value: number) => void;
  min?: number;
  max?: number;
  suffix?: string;
}) {
  return (
    <span className="ctl__num">
      <input
        className="ctl__input"
        type="number"
        value={value}
        min={min}
        max={max}
        onChange={(event) => {
          const next = Number(event.target.value);
          /* An empty field parses as NaN, which would write NaN into the
             document and render as "NaNpx" in the email. */
          if (Number.isFinite(next)) onChange(Math.min(max, Math.max(min, next)));
        }}
      />
      {suffix && <span className="ctl__suffix">{suffix}</span>}
    </span>
  );
}

/**
 * A colour, as a swatch plus the hex.
 *
 * The text field is not decoration: a brand colour arrives as a hex code
 * from a designer, and typing it is faster and more exact than hunting for
 * it in the operating system's colour wheel.
 */
function Colour({
  value,
  onChange,
  allowEmpty,
}: {
  value: string | undefined;
  onChange: (value: string | undefined) => void;
  allowEmpty?: boolean;
}) {
  return (
    <span className="ctl__colour">
      <input
        type="color"
        className="ctl__swatch"
        value={value && /^#[0-9a-f]{6}$/i.test(value) ? value : "#ffffff"}
        onChange={(event) => onChange(event.target.value)}
      />
      <input
        className="ctl__input"
        value={value ?? ""}
        placeholder={allowEmpty ? "None" : "#000000"}
        onChange={(event) => onChange(event.target.value || undefined)}
      />
      {allowEmpty && value && (
        <button type="button" className="ctl__clear" onClick={() => onChange(undefined)}>
          Clear
        </button>
      )}
    </span>
  );
}

function Choice<T extends string>({
  value,
  options,
  onChange,
}: {
  value: T;
  options: { value: T; label: string }[];
  onChange: (value: T) => void;
}) {
  return (
    <select
      className="ctl__input"
      value={value}
      onChange={(event) => onChange(event.target.value as T)}
    >
      {options.map((option) => (
        <option key={option.value} value={option.value}>
          {option.label}
        </option>
      ))}
    </select>
  );
}

function Switch({
  value,
  onChange,
  label,
}: {
  value: boolean;
  onChange: (value: boolean) => void;
  label: string;
}) {
  return (
    <button
      type="button"
      className={value ? "ctl__toggle is-on" : "ctl__toggle"}
      aria-pressed={value}
      onClick={() => onChange(!value)}
    >
      {label}
    </button>
  );
}

function AlignPicker({ value, onChange }: { value: Align; onChange: (value: Align) => void }) {
  const options: { value: Align; Icon: typeof AlignLeft }[] = [
    { value: "left", Icon: AlignLeft },
    { value: "center", Icon: AlignCenter },
    { value: "right", Icon: AlignRight },
  ];

  return (
    <span className="ctl__group">
      {options.map(({ value: option, Icon }) => (
        <button
          key={option}
          type="button"
          className={value === option ? "ctl__seg is-on" : "ctl__seg"}
          aria-pressed={value === option}
          title={option}
          onClick={() => onChange(option)}
        >
          <Icon size={15} strokeWidth={2} />
        </button>
      ))}
    </span>
  );
}

/**
 * Padding on four sides.
 *
 * "Linked" is the default because four independent numbers is how people
 * produce an email that is 24px from the left edge and 12px from the right
 * without noticing.
 */
function SpacingPicker({
  value,
  onChange,
}: {
  value: Spacing;
  onChange: (value: Spacing) => void;
}) {
  const linked =
    value.top === value.bottom && value.left === value.right;

  return (
    <span className="ctl__spacing">
      {linked ? (
        <>
          <Num
            value={value.top}
            suffix="↕"
            max={120}
            onChange={(next) => onChange({ ...value, top: next, bottom: next })}
          />
          <Num
            value={value.left}
            suffix="↔"
            max={120}
            onChange={(next) => onChange({ ...value, left: next, right: next })}
          />
          <button
            type="button"
            className="ctl__clear"
            onClick={() => onChange({ ...value, bottom: value.top + 1 })}
            title="Set each side separately"
          >
            Sides
          </button>
        </>
      ) : (
        <>
          <Num value={value.top} suffix="T" max={120} onChange={(n) => onChange({ ...value, top: n })} />
          <Num value={value.right} suffix="R" max={120} onChange={(n) => onChange({ ...value, right: n })} />
          <Num value={value.bottom} suffix="B" max={120} onChange={(n) => onChange({ ...value, bottom: n })} />
          <Num value={value.left} suffix="L" max={120} onChange={(n) => onChange({ ...value, left: n })} />
          <button
            type="button"
            className="ctl__clear"
            onClick={() => onChange({ top: value.top, bottom: value.top, left: value.left, right: value.left })}
            title="Link opposite sides"
          >
            Link
          </button>
        </>
      )}
    </span>
  );
}
/* --------------------------------------------------------- per-kind -- */

/**
 * The fields for one kind of block.
 *
 * Split into a component per kind, rather than a run of `block.kind === ...`
 * branches sharing one setter, because of how `Block` is typed: it is a
 * union, so `keyof Block` is only the three keys every block has. A single
 * shared setter can therefore write `id`, `kind` and `style` and nothing
 * else — every real field had to be forced through a cast, which is exactly
 * where a typo in a field name would have gone unnoticed.
 *
 * Narrowing at the component boundary gives each one a concrete block type,
 * so `set` below checks both the field name and the value against that kind.
 */
type Fields<K extends Block["kind"]> = {
  block: Extract<Block, { kind: K }>;
  onChange: (next: Block) => void;
};

function setterFor<B extends Block>(block: B, onChange: (next: Block) => void) {
  return <K extends keyof B>(key: K, value: B[K]) =>
    onChange({ ...block, [key]: value } as Block);
}

function HeadlineFields({ block, onChange }: Fields<"headline">) {
  const set = setterFor(block, onChange);
  return (
    <>
      <Row label="Text"><Area value={block.text} onChange={(v) => set("text", v)} /></Row>
      <Row label="Level" hint="A real heading tag — screen readers and Gmail's reader mode use it.">
        <Choice
          value={String(block.level)}
          options={[
            { value: "1", label: "H1 — page title" },
            { value: "2", label: "H2 — section" },
            { value: "3", label: "H3 — subsection" },
          ]}
          onChange={(v) => set("level", Number(v) as 1 | 2 | 3)}
        />
      </Row>
      <Row label="Size"><Num value={block.fontSize} min={10} max={60} suffix="px" onChange={(v) => set("fontSize", v)} /></Row>
      <Row label="Line height"><Num value={block.lineHeight} min={1} max={3} suffix="×" onChange={(v) => set("lineHeight", v)} /></Row>
      <Row label="Colour"><Colour value={block.color} onChange={(v) => set("color", v ?? "#000000")} /></Row>
      <Row label="Colour in dark mode" hint="Left empty, the light colour is used."><Colour allowEmpty value={block.darkColor} onChange={(v) => set("darkColor", v)} /></Row>
      <Row label="Align"><AlignPicker value={block.align} onChange={(v) => set("align", v)} /></Row>
      <Row label="Style">
        <span className="ctl__group">
          <Switch value={block.bold} label="B" onChange={(v) => set("bold", v)} />
          <Switch value={block.italic} label="I" onChange={(v) => set("italic", v)} />
          <Switch value={block.underline} label="U" onChange={(v) => set("underline", v)} />
        </span>
      </Row>
    </>
  );
}

function ParagraphFields({ block, onChange }: Fields<"paragraph">) {
  const set = setterFor(block, onChange);
  return (
    <>
      <Row label="Text" hint="A blank line starts a new paragraph."><Area value={block.text} onChange={(v) => set("text", v)} /></Row>
      <Row label="Size"><Num value={block.fontSize} min={10} max={32} suffix="px" onChange={(v) => set("fontSize", v)} /></Row>
      <Row label="Line height"><Num value={block.lineHeight} min={1} max={3} suffix="×" onChange={(v) => set("lineHeight", v)} /></Row>
      <Row label="Colour"><Colour value={block.color} onChange={(v) => set("color", v ?? "#000000")} /></Row>
      <Row label="Colour in dark mode"><Colour allowEmpty value={block.darkColor} onChange={(v) => set("darkColor", v)} /></Row>
      <Row label="Link style" hint="Bare URLs in the text become links in this colour."><Colour value={block.linkColor} onChange={(v) => set("linkColor", v ?? "#0000ee")} /></Row>
      <Row label="Align"><AlignPicker value={block.align} onChange={(v) => set("align", v)} /></Row>
    </>
  );
}

function ButtonFields({ block, onChange }: Fields<"button">) {
  const set = setterFor(block, onChange);
  return (
    <>
      <Row label="Label"><Text value={block.label} onChange={(v) => set("label", v)} /></Row>
      <Row label="Link" hint="Must start with https://"><Text value={block.href} placeholder="https://" onChange={(v) => set("href", v)} /></Row>
      <Row label="Background"><Colour value={block.background} onChange={(v) => set("background", v ?? "#000000")} /></Row>
      <Row label="Text colour"><Colour value={block.color} onChange={(v) => set("color", v ?? "#ffffff")} /></Row>
      <Row label="Size"><Num value={block.fontSize} min={10} max={28} suffix="px" onChange={(v) => set("fontSize", v)} /></Row>
      <Row label="Padding"><span className="ctl__group"><Num value={block.paddingX} max={60} suffix="↔" onChange={(v) => set("paddingX", v)} /><Num value={block.paddingY} max={40} suffix="↕" onChange={(v) => set("paddingY", v)} /></span></Row>
      <Row label="Corners"><Num value={block.radius} max={40} suffix="px" onChange={(v) => set("radius", v)} /></Row>
      <Row label="Align"><AlignPicker value={block.align} onChange={(v) => set("align", v)} /></Row>
      <Row label="Options">
        <span className="ctl__group">
          <Switch value={block.bold} label="Bold" onChange={(v) => set("bold", v)} />
          <Switch value={block.fullWidth} label="Full width" onChange={(v) => set("fullWidth", v)} />
        </span>
      </Row>
    </>
  );
}

function ImageFields({ block, onChange }: Fields<"image">) {
  const set = setterFor(block, onChange);
  return (
    <>
      <ImageSource label="Picture" value={block.src} onChange={(v) => set("src", v)} />
      <Row label="Alt text" hint="Most clients block images by default. This is what the reader sees first.">
        <Text value={block.alt} onChange={(v) => set("alt", v)} />
      </Row>
      <Row label="Links to"><Text value={block.href ?? ""} placeholder="https://" onChange={(v) => set("href", v || undefined)} /></Row>
      <Row label="Width"><Num value={block.width} min={10} max={100} suffix="%" onChange={(v) => set("width", v)} /></Row>
      <Row label="Corners"><Num value={block.radius} max={40} suffix="px" onChange={(v) => set("radius", v)} /></Row>
      <Row label="Align"><AlignPicker value={block.align} onChange={(v) => set("align", v)} /></Row>
    </>
  );
}

function LogoFields({ block, onChange }: Fields<"logo">) {
  const set = setterFor(block, onChange);
  return (
    <>
      <ImageSource label="Picture" value={block.src} onChange={(v) => set("src", v)} />
      <Row label="Alt text"><Text value={block.alt} onChange={(v) => set("alt", v)} /></Row>
      <Row label="Links to"><Text value={block.href ?? ""} placeholder="https://" onChange={(v) => set("href", v || undefined)} /></Row>
      <Row label="Width"><Num value={block.width} min={40} max={400} suffix="px" onChange={(v) => set("width", v)} /></Row>
      <Row label="Align"><AlignPicker value={block.align} onChange={(v) => set("align", v)} /></Row>
    </>
  );
}

function SeparatorFields({ block, onChange }: Fields<"separator">) {
  const set = setterFor(block, onChange);
  return (
    <>
      <Row label="Thickness"><Num value={block.thickness} min={1} max={12} suffix="px" onChange={(v) => set("thickness", v)} /></Row>
      <Row label="Line"><Choice value={block.lineStyle} options={[{ value: "solid", label: "Solid" }, { value: "dashed", label: "Dashed" }, { value: "dotted", label: "Dotted" }]} onChange={(v) => set("lineStyle", v)} /></Row>
      <Row label="Colour"><Colour value={block.color} onChange={(v) => set("color", v ?? "#e3e3e0")} /></Row>
      <Row label="Colour in dark mode"><Colour allowEmpty value={block.darkColor} onChange={(v) => set("darkColor", v)} /></Row>
      <Row label="Width"><Num value={block.width} min={10} max={100} suffix="%" onChange={(v) => set("width", v)} /></Row>
      <Row label="Align"><AlignPicker value={block.align} onChange={(v) => set("align", v)} /></Row>
    </>
  );
}

function SocialFields({ block, onChange }: Fields<"social">) {
  const set = setterFor(block, onChange);
  return (
    <>
      <Row label="Icon size"><Num value={block.size} min={18} max={64} suffix="px" onChange={(v) => set("size", v)} /></Row>
      <Row label="Gap"><Num value={block.gap} max={40} suffix="px" onChange={(v) => set("gap", v)} /></Row>
      <Row label="Icon colour"><Colour value={block.iconBackground} onChange={(v) => set("iconBackground", v ?? "#000000")} /></Row>
      <Row label="Letter colour"><Colour value={block.iconColor} onChange={(v) => set("iconColor", v ?? "#ffffff")} /></Row>
      <Row label="Align"><AlignPicker value={block.align} onChange={(v) => set("align", v)} /></Row>

      <div className="settings__list">
        <span className="ctl__label">Links</span>
        {block.links.map((link, index) => (
          <div className="settings__listrow" key={index}>
            <Choice
              value={link.network}
              options={Object.entries(SOCIAL_LABELS).map(([value, label]) => ({
                value: value as SocialNetwork,
                label,
              }))}
              onChange={(network) =>
                set(
                  "links",
                  block.links.map((item, position) =>
                    position === index ? { ...item, network } : item,
                  ),
                )
              }
            />
            <Text
              value={link.href}
              placeholder="https://"
              onChange={(href) =>
                set(
                  "links",
                  block.links.map((item, position) =>
                    position === index ? { ...item, href } : item,
                  ),
                )
              }
            />
            <button
              type="button"
              className="settings__remove"
              title="Remove"
              onClick={() => set("links", block.links.filter((_, p) => p !== index))}
            >
              <Trash2 size={14} strokeWidth={2} />
            </button>
          </div>
        ))}
        <button
          type="button"
          className="settings__add"
          onClick={() => set("links", [...block.links, { network: "website", href: "" }])}
        >
          <Plus size={14} strokeWidth={2} /> Add a link
        </button>
      </div>
    </>
  );
}

function MenuFields({ block, onChange }: Fields<"menu">) {
  const set = setterFor(block, onChange);
  return (
    <>
      <Row label="Size"><Num value={block.fontSize} min={10} max={24} suffix="px" onChange={(v) => set("fontSize", v)} /></Row>
      <Row label="Gap"><Num value={block.gap} max={60} suffix="px" onChange={(v) => set("gap", v)} /></Row>
      <Row label="Colour"><Colour value={block.color} onChange={(v) => set("color", v ?? "#000000")} /></Row>
      <Row label="Colour in dark mode"><Colour allowEmpty value={block.darkColor} onChange={(v) => set("darkColor", v)} /></Row>
      <Row label="Align"><AlignPicker value={block.align} onChange={(v) => set("align", v)} /></Row>
      <Row label="Bold"><Switch value={block.bold} label="Bold" onChange={(v) => set("bold", v)} /></Row>

      <div className="settings__list">
        <span className="ctl__label">Items</span>
        {block.items.map((item, index) => (
          <div className="settings__listrow" key={index}>
            <Text
              value={item.label}
              onChange={(label) =>
                set("items", block.items.map((entry, p) => (p === index ? { ...entry, label } : entry)))
              }
            />
            <Text
              value={item.href}
              placeholder="https://"
              onChange={(href) =>
                set("items", block.items.map((entry, p) => (p === index ? { ...entry, href } : entry)))
              }
            />
            <button
              type="button"
              className="settings__remove"
              title="Remove"
              onClick={() => set("items", block.items.filter((_, p) => p !== index))}
            >
              <Trash2 size={14} strokeWidth={2} />
            </button>
          </div>
        ))}
        <button
          type="button"
          className="settings__add"
          onClick={() => set("items", [...block.items, { label: "New item", href: "" }])}
        >
          <Plus size={14} strokeWidth={2} /> Add an item
        </button>
      </div>
    </>
  );
}

function ProductFields({ block, onChange }: Fields<"product">) {
  const set = setterFor(block, onChange);
  return (
    <>
      <ImageSource label="Picture" value={block.image} onChange={(v) => set("image", v)} />
      <Row label="Alt text"><Text value={block.alt} onChange={(v) => set("alt", v)} /></Row>
      <Row label="Title"><Text value={block.title} onChange={(v) => set("title", v)} /></Row>
      <Row label="Description"><Area value={block.description} onChange={(v) => set("description", v)} /></Row>
      <Row label="Price"><Text value={block.price} placeholder="Leave empty to hide" onChange={(v) => set("price", v)} /></Row>
      <Row label="Button label"><Text value={block.buttonLabel} placeholder="Leave empty to hide" onChange={(v) => set("buttonLabel", v)} /></Row>
      <Row label="Link"><Text value={block.href} placeholder="https://" onChange={(v) => set("href", v)} /></Row>
      <Row label="Title colour"><Colour value={block.titleColor} onChange={(v) => set("titleColor", v ?? "#000000")} /></Row>
      <Row label="Text colour"><Colour value={block.textColor} onChange={(v) => set("textColor", v ?? "#666666")} /></Row>
      <Row label="Button colour"><Colour value={block.buttonBackground} onChange={(v) => set("buttonBackground", v ?? "#000000")} /></Row>
      <Row label="Align"><AlignPicker value={block.align} onChange={(v) => set("align", v)} /></Row>
    </>
  );
}

function VideoFields({ block, onChange }: Fields<"video">) {
  const set = setterFor(block, onChange);
  return (
    <>
      <ImageSource
        label="Thumbnail"
        value={block.thumbnail}
        hint="No mail client plays video. This is a poster picture that links out to it."
        onChange={(v) => set("thumbnail", v)}
      />
      <Row label="Alt text"><Text value={block.alt} onChange={(v) => set("alt", v)} /></Row>
      <Row label="Video link"><Text value={block.href} placeholder="https://" onChange={(v) => set("href", v)} /></Row>
      <Row label="Width"><Num value={block.width} min={10} max={100} suffix="%" onChange={(v) => set("width", v)} /></Row>
      <Row label="Play button"><Switch value={block.playButton} label="Show" onChange={(v) => set("playButton", v)} /></Row>
      <Row label="Play colour"><Colour value={block.playButtonColor} onChange={(v) => set("playButtonColor", v ?? "#ffffff")} /></Row>
      <Row label="Align"><AlignPicker value={block.align} onChange={(v) => set("align", v)} /></Row>
    </>
  );
}

function HtmlFields({ block, onChange }: Fields<"html">) {
  const set = setterFor(block, onChange);
  return (
    <>
      <div className="ctl">
        <span className="ctl__label">HTML</span>
        <textarea
          className="ctl__area ctl__code"
          value={block.html}
          rows={16}
          spellCheck={false}
          onChange={(event) => set("html", event.target.value)}
        />
        <span className="ctl__hint">
          Edit the text right in the code. Merge tags like {"{{first_name}}"} work here. Scripts and forms are
          removed when it sends, and the unsubscribe footer is added for you.
        </span>
      </div>
      <div className="ctl">
        <span className="ctl__label">Extra CSS</span>
        <textarea
          className="ctl__area ctl__code"
          value={block.css}
          rows={5}
          spellCheck={false}
          placeholder="Optional. Any <style> blocks inside the HTML are used as well."
          onChange={(event) => set("css", event.target.value)}
        />
      </div>
    </>
  );
}

function TimerFields({ block, onChange }: Fields<"timer">) {
  const set = setterFor(block, onChange);
  return (
    <>
      <Row
        label="Deadline"
        hint="Printed as a date. Email cannot run a live countdown — see the note below."
      >
        <input
          className="ctl__input"
          type="datetime-local"
          value={toLocalInput(block.deadline)}
          onChange={(event) => {
            const parsed = new Date(event.target.value);
            if (!Number.isNaN(parsed.getTime())) set("deadline", parsed.toISOString());
          }}
        />
      </Row>
      <Row label="Label"><Text value={block.label} onChange={(v) => set("label", v)} /></Row>
      <Row label="Size"><Num value={block.fontSize} min={10} max={32} suffix="px" onChange={(v) => set("fontSize", v)} /></Row>
      <Row label="Colour"><Colour value={block.color} onChange={(v) => set("color", v ?? "#000000")} /></Row>
      <Row label="Colour in dark mode"><Colour allowEmpty value={block.darkColor} onChange={(v) => set("darkColor", v)} /></Row>
      <Row label="Date colour"><Colour value={block.accent} onChange={(v) => set("accent", v ?? "#b2531f")} /></Row>
      <Row label="Align"><AlignPicker value={block.align} onChange={(v) => set("align", v)} /></Row>
      <p className="settings__note">
        A ticking clock in an email is an animated image drawn by an outside server on
        every open. That means a third party sees your recipients, and a broken image
        the day it stops. This prints the date instead.
      </p>
    </>
  );
}

function ContainerFields({ block, onChange }: Fields<"container">) {
  const set = setterFor(block, onChange);
  return (
    <>
      <Row label="Columns">
        <Choice
          value={String(block.columns)}
          options={[{ value: "1", label: "One" }, { value: "2", label: "Two" }]}
          onChange={(value) => {
            const columns = Number(value) as 1 | 2;
            /* Going from two to one keeps the left column's blocks and
               appends the right's rather than discarding them. */
            const children =
              columns === 1
                ? [[...(block.children[0] ?? []), ...(block.children[1] ?? [])]]
                : [block.children[0] ?? [], block.children[1] ?? []];
            onChange({ ...block, columns, children });
          }}
        />
      </Row>
      {block.columns === 2 && (
        <Row label="Left column" hint="Both stack to full width on a phone.">
          <Num value={block.leftWidth} min={20} max={80} suffix="%" onChange={(v) => set("leftWidth", v)} />
        </Row>
      )}
      <Row label="Align contents">
        <Choice
          value={block.verticalAlign}
          options={[{ value: "top", label: "Top" }, { value: "middle", label: "Middle" }, { value: "bottom", label: "Bottom" }]}
          onChange={(v) => set("verticalAlign", v)}
        />
      </Row>
    </>
  );
}

/* ---------------------------------------------------------------- panel -- */

export function BlockSettings({ block, onChange }: Props) {
  /* Only the shared style is set here; each kind's own fields belong to its
     component above, where the block's type is known. Every setter rebuilds
     the block rather than mutating it, so the undo stack can keep previous
     documents by reference. */
  const setStyle = (patch: Partial<BlockStyle>) =>
    onChange({ ...block, style: { ...block.style, ...patch } });

  return (
    <div className="settings">
      <header className="settings__head">
        <h3>{BLOCK_LABELS[block.kind]}</h3>
      </header>

      <div className="settings__body">
        {block.kind === "headline" && <HeadlineFields block={block} onChange={onChange} />}

        {block.kind === "paragraph" && <ParagraphFields block={block} onChange={onChange} />}

        {block.kind === "button" && <ButtonFields block={block} onChange={onChange} />}

        {block.kind === "image" && <ImageFields block={block} onChange={onChange} />}

        {block.kind === "logo" && <LogoFields block={block} onChange={onChange} />}

        {block.kind === "separator" && <SeparatorFields block={block} onChange={onChange} />}

        {block.kind === "social" && <SocialFields block={block} onChange={onChange} />}

        {block.kind === "menu" && <MenuFields block={block} onChange={onChange} />}

        {block.kind === "product" && <ProductFields block={block} onChange={onChange} />}

        {block.kind === "video" && <VideoFields block={block} onChange={onChange} />}

        {block.kind === "timer" && <TimerFields block={block} onChange={onChange} />}

        {block.kind === "html" && <HtmlFields block={block} onChange={onChange} />}

        {block.kind === "container" && <ContainerFields block={block} onChange={onChange} />}

        {/* ------------------------------------------------- common style -- */}

        <div className="settings__divider">Block layout</div>

        <Row label="Spacing"><SpacingPicker value={block.style.padding} onChange={(padding) => setStyle({ padding })} /></Row>
        <Row label="Background"><Colour allowEmpty value={block.style.background} onChange={(background) => setStyle({ background })} /></Row>
        <Row label="Background in dark mode"><Colour allowEmpty value={block.style.darkBackground} onChange={(darkBackground) => setStyle({ darkBackground })} /></Row>

        <Row label="Border">
          <span className="ctl__group">
            <Num value={block.style.border.width} max={12} suffix="px" onChange={(width) => setStyle({ border: { ...block.style.border, width } })} />
            <Choice
              value={block.style.border.style}
              options={[{ value: "solid", label: "Solid" }, { value: "dashed", label: "Dashed" }, { value: "dotted", label: "Dotted" }]}
              onChange={(style) => setStyle({ border: { ...block.style.border, style } })}
            />
          </span>
        </Row>
        <Row label="Border colour"><Colour value={block.style.border.color} onChange={(color) => setStyle({ border: { ...block.style.border, color: color ?? "#e3e3e0" } })} /></Row>
        <Row label="Corners" hint="Outlook squares these off. Harmless everywhere else.">
          <Num value={block.style.border.radius} max={40} suffix="px" onChange={(radius) => setStyle({ border: { ...block.style.border, radius } })} />
        </Row>

        <Row label="Visibility">
          <Choice
            value={block.style.visibility}
            options={[
              { value: "all", label: "Everywhere" },
              { value: "desktop", label: "Desktop only" },
              { value: "mobile", label: "Mobile only" },
            ]}
            onChange={(visibility) => setStyle({ visibility: visibility as Visibility })}
          />
        </Row>
      </div>
    </div>
  );
}

/** An ISO instant as the local value a datetime-local input expects. */
function toLocalInput(iso: string): string {
  const at = new Date(iso);
  if (Number.isNaN(at.getTime())) return "";
  const pad = (value: number) => String(value).padStart(2, "0");
  return (
    `${at.getFullYear()}-${pad(at.getMonth() + 1)}-${pad(at.getDate())}` +
    `T${pad(at.getHours())}:${pad(at.getMinutes())}`
  );
}
