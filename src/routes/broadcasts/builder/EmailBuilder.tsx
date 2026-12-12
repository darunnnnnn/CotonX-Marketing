import { useCallback, useMemo, useState } from "react";
import {
  Copy,
  LayoutTemplate,
  Save,
  Monitor,
  Moon,
  Redo2,
  Send,
  Smartphone,
  Sun,
  Trash2,
  Undo2,
} from "lucide-react";
import {
  createBlock,
  duplicateBlock,
  findBlock,
  insertBlock,
  locate,
  moveBlock,
  removeBlock,
  replaceBlock,
} from "../../../lib/email/blocks";
import type { Block, BlockKind, BlockPath, EmailDocument } from "../../../lib/email/blocks";
import type { HeaderTemplate, StarterTemplate } from "../../../lib/email/templates";
import { BlockCanvas } from "./BlockCanvas";
import { BlockPalette } from "./BlockPalette";
import { BlockSettings } from "./BlockSettings";
import { TemplateGallery } from "./TemplateGallery";
import { saveTemplate } from "../../../lib/email/templateLibrary";
import "./builder.css";

type Props = {
  document: EmailDocument;
  onChange: (next: EmailDocument) => void;
  /** Resolved merge values for the previewed recipient. */
  values?: Record<string, string>;
  /** Sends the current design to one address. Returns an error, or nothing. */
  onSendTest?: (to: string) => Promise<string | undefined>;
  /**
   * Called instead of `onChange` when a whole template is applied, so the
   * caller can take the template's suggested subject in the same update.
   */
  onApplyTemplate?: (next: EmailDocument, template: StarterTemplate) => void;
  /** The broadcast's subject, stored with a design saved as a template. */
  subject?: string;
};

/**
 * The email designer.
 *
 * Three panes: what you can add, what you are building, and what the
 * selected thing looks like. The middle one is an iframe running the real
 * renderer — see BlockCanvas for why that matters more than it sounds.
 *
 * Undo is a stack of whole documents rather than a list of reverse
 * operations. A document here is a few kilobytes of plain data and every
 * edit already produces a fresh tree, so keeping fifty of them costs almost
 * nothing and removes the entire category of bug where an undo handler and
 * its edit disagree about what they did.
 */
export function EmailBuilder({ document: email, onChange, values, onSendTest, onApplyTemplate, subject }: Props) {
  /* An empty design opens on the gallery: picking a template is the first
     thing nearly everyone does, and a blank canvas is the least useful view. */
  const [galleryOpen, setGalleryOpen] = useState(email.blocks.length === 0);
  const [selectedId, setSelectedId] = useState<string | undefined>();
  const [dark, setDark] = useState(false);
  const [mobile, setMobile] = useState(false);
  const [dragKind, setDragKind] = useState<BlockKind | undefined>();
  const [dragId, setDragId] = useState<string | undefined>();
  const [testTo, setTestTo] = useState("");
  const [testState, setTestState] = useState<"idle" | "sending" | "sent">("idle");
  const [testError, setTestError] = useState<string | undefined>();
  const [saveState, setSaveState] = useState<{ kind: "saving" | "saved" | "error"; message?: string }>();

  const saveAsTemplate = async () => {
    if (email.blocks.length === 0) return;
    const name = window.prompt("Name this template so the team can find it in Your templates:", "");
    if (!name?.trim()) return;
    setSaveState({ kind: "saving" });
    try {
      await saveTemplate({ name, description: "", subject: subject ?? "", design: email, source: "saved" });
      setSaveState({ kind: "saved", message: `Saved “${name.trim()}” to Your templates.` });
    } catch (problem) {
      setSaveState({ kind: "error", message: problem instanceof Error ? problem.message : String(problem) });
    }
  };

  /* State, not a ref: the two buttons' disabled attribute is derived from
     these, so they are part of what renders. */
  const [history, setHistory] = useState<{ past: EmailDocument[]; future: EmailDocument[] }>({
    past: [],
    future: [],
  });

  const commit = useCallback(
    (next: EmailDocument) => {
      setHistory((current) => ({ past: [...current.past.slice(-49), email], future: [] }));
      onChange(next);
    },
    [email, onChange],
  );

  const undo = () => {
    const previous = history.past[history.past.length - 1];
    if (!previous) return;
    setHistory((current) => ({
      past: current.past.slice(0, -1),
      future: [email, ...current.future.slice(0, 49)],
    }));
    onChange(previous);
  };

  const redo = () => {
    const [next] = history.future;
    if (!next) return;
    setHistory((current) => ({
      past: [...current.past, email],
      future: current.future.slice(1),
    }));
    onChange(next);
  };

  const selected = useMemo(
    () => (selectedId ? findBlock(email.blocks, selectedId) : undefined),
    [email.blocks, selectedId],
  );

  const setBlocks = (blocks: Block[]) => commit({ ...email, blocks });

  /** Where a click-to-insert puts a new block: after the selection, or at the end. */
  const insertionPoint = (): BlockPath => {
    if (!selectedId) return { column: 0, index: email.blocks.length };
    const at = locate(email.blocks, selectedId);
    return at ? { ...at, index: at.index + 1 } : { column: 0, index: email.blocks.length };
  };

  const addBlock = (kind: BlockKind, at: BlockPath) => {
    const block = createBlock(kind, email.theme);
    setBlocks(insertBlock(email.blocks, block, at));
    setSelectedId(block.id);
  };

  const handleDrop = (at: BlockPath) => {
    if (dragKind) {
      addBlock(dragKind, at);
    } else if (dragId) {
      setBlocks(moveBlock(email.blocks, dragId, at));
    }
    setDragKind(undefined);
    setDragId(undefined);
  };

  const applyHeader = (template: HeaderTemplate) => {
    const header = template.build(email.theme);
    setBlocks([...header, ...email.blocks]);
    setSelectedId(header[0]?.id);
  };

  const nudge = (direction: -1 | 1) => {
    if (!selectedId) return;
    const at = locate(email.blocks, selectedId);
    if (!at) return;
    setBlocks(moveBlock(email.blocks, selectedId, { ...at, index: at.index + direction }));
  };

  const sendTest = async () => {
    if (!onSendTest || !testTo.trim()) return;
    setTestState("sending");
    setTestError(undefined);
    const problem = await onSendTest(testTo.trim());
    if (problem) {
      setTestError(problem);
      setTestState("idle");
    } else {
      setTestState("sent");
      window.setTimeout(() => setTestState("idle"), 4000);
    }
  };

  return (
    <div className="builder">
      <div className="builder__bar">
        <div className="builder__bargroup">
          <button
            type="button"
            className="builder__icon"
            onClick={undo}
            disabled={history.past.length === 0}
            title="Undo"
          >
            <Undo2 size={16} strokeWidth={2} />
          </button>
          <button
            type="button"
            className="builder__icon"
            onClick={redo}
            disabled={history.future.length === 0}
            title="Redo"
          >
            <Redo2 size={16} strokeWidth={2} />
          </button>
        </div>

        <div className="builder__bargroup" role="group" aria-label="Preview width">
          <button
            type="button"
            className={mobile ? "builder__seg" : "builder__seg is-on"}
            aria-pressed={!mobile}
            onClick={() => setMobile(false)}
            title="Desktop width"
          >
            <Monitor size={15} strokeWidth={2} /> Desktop
          </button>
          <button
            type="button"
            className={mobile ? "builder__seg is-on" : "builder__seg"}
            aria-pressed={mobile}
            onClick={() => setMobile(true)}
            title="Phone width"
          >
            <Smartphone size={15} strokeWidth={2} /> Mobile
          </button>
        </div>

        <div className="builder__bargroup" role="group" aria-label="Colour scheme">
          <button
            type="button"
            className={dark ? "builder__seg" : "builder__seg is-on"}
            aria-pressed={!dark}
            onClick={() => setDark(false)}
            title="Light"
          >
            <Sun size={15} strokeWidth={2} />
          </button>
          <button
            type="button"
            className={dark ? "builder__seg is-on" : "builder__seg"}
            aria-pressed={dark}
            onClick={() => setDark(true)}
            title="How it looks for a reader whose client is in dark mode"
          >
            <Moon size={15} strokeWidth={2} />
          </button>
        </div>

        <button
          type="button"
          className="builder__templates"
          onClick={() => setGalleryOpen(true)}
          title="Start from a ready-made email"
        >
          <LayoutTemplate size={15} strokeWidth={2} />
          Templates
        </button>

        <button
          type="button"
          className="builder__saveas"
          onClick={() => void saveAsTemplate()}
          disabled={email.blocks.length === 0 || saveState?.kind === "saving"}
          title="Keep this design in Your templates to reuse later"
        >
          <Save size={15} strokeWidth={2} />
          {saveState?.kind === "saving" ? "Saving…" : "Save as template"}
        </button>

        {onSendTest && (
          <div className="builder__test">
            <input
              className="builder__testinput"
              type="email"
              placeholder="you@cotonex.com"
              value={testTo}
              onChange={(event) => setTestTo(event.target.value)}
            />
            <button
              type="button"
              className="builder__send"
              onClick={() => void sendTest()}
              disabled={testState === "sending" || !testTo.trim()}
            >
              <Send size={14} strokeWidth={2} />
              {testState === "sending" ? "Sending…" : testState === "sent" ? "Sent" : "Send test"}
            </button>
          </div>
        )}
      </div>

      {galleryOpen && (
        <TemplateGallery
          values={values}
          onClose={() => setGalleryOpen(false)}
          onPick={(template) => {
            const replace =
              email.blocks.length === 0 ||
              window.confirm(`Replace everything in this email with “${template.label}”?`);
            if (!replace) return;
            const next = template.build();
            setHistory((current) => ({ past: [...current.past.slice(-49), email], future: [] }));
            if (onApplyTemplate) onApplyTemplate(next, template);
            else onChange(next);
            setSelectedId(undefined);
            setGalleryOpen(false);
          }}
        />
      )}

      {testError && <div className="notice notice--warn builder__error">{testError}</div>}
      {saveState?.message && (
        <div
          className={`notice ${saveState.kind === "error" ? "notice--warn" : "notice--info"} builder__error`}
          role="status"
        >
          {saveState.message}
        </div>
      )}

      <div className="builder__panes">
        <BlockPalette
          theme={email.theme}
          onInsert={(kind) => addBlock(kind, insertionPoint())}
          onDragStart={setDragKind}
          onDragEnd={() => setDragKind(undefined)}
          onHeader={applyHeader}
        />

        <div className="builder__stage">
          <BlockCanvas
            document={email}
            selectedId={selectedId}
            dark={dark}
            mobile={mobile}
            values={values}
            dragging={Boolean(dragKind || dragId)}
            onSelect={setSelectedId}
            onDropAt={handleDrop}
          />

          {selected && (
            <div className="builder__blockbar">
              <span className="builder__blockname">{selected.kind}</span>
              <button type="button" onClick={() => nudge(-1)} title="Move up">↑</button>
              <button type="button" onClick={() => nudge(1)} title="Move down">↓</button>
              <button
                type="button"
                draggable
                onDragStart={(event) => {
                  event.dataTransfer.effectAllowed = "move";
                  event.dataTransfer.setData("text/plain", selected.id);
                  setDragId(selected.id);
                }}
                onDragEnd={() => setDragId(undefined)}
                title="Drag to a new position"
              >
                Drag
              </button>
              <button
                type="button"
                onClick={() => {
                  const copy = duplicateBlock(selected);
                  const at = locate(email.blocks, selected.id);
                  setBlocks(
                    insertBlock(email.blocks, copy, at ? { ...at, index: at.index + 1 } : { column: 0, index: email.blocks.length }),
                  );
                  setSelectedId(copy.id);
                }}
                title="Duplicate"
              >
                <Copy size={14} strokeWidth={2} />
              </button>
              <button
                type="button"
                className="is-danger"
                onClick={() => {
                  setBlocks(removeBlock(email.blocks, selected.id));
                  setSelectedId(undefined);
                }}
                title="Delete"
              >
                <Trash2 size={14} strokeWidth={2} />
              </button>
            </div>
          )}
        </div>

        {selected ? (
          <BlockSettings
            block={selected}
            onChange={(next) => setBlocks(replaceBlock(email.blocks, selected.id, next))}
          />
        ) : (
          <div className="settings settings--empty">
            <p>Select a block in the email to change it.</p>
            <p className="ctl__hint">
              Drag a block from the left, or click one to add it below whatever is selected.
            </p>
          </div>
        )}
      </div>
    </div>
  );
}
