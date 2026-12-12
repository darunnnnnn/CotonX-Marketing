import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ArrowLeft, FileUp, Trash2, Upload, X } from "lucide-react";
import type { EmailDocument } from "../../../lib/email/blocks";
import { importHtml } from "../../../lib/email/html";
import { ownStyles, renderDocument } from "../../../lib/email/render";
import { STARTER_TEMPLATES } from "../../../lib/email/templates";
import type { StarterTemplate } from "../../../lib/email/templates";
import {
  asStarter,
  deleteSavedTemplate,
  documentFromHtml,
  listSavedTemplates,
  saveTemplate,
} from "../../../lib/email/templateLibrary";
import type { SavedTemplate } from "../../../lib/email/templateLibrary";

type Props = {
  onPick: (template: StarterTemplate) => void;
  onClose: () => void;
  /** Merge values for the previewed recipient, so thumbnails read naturally. */
  values?: Record<string, string>;
};

/** Width the email is laid out at inside a thumbnail, before it is scaled down. */
const FRAME_WIDTH = 640;

/** Larger than this is almost always a file with pictures pasted inside it. */
const MAX_FILE_BYTES = 2 * 1024 * 1024;

/** Gmail hides everything after roughly this much HTML behind "View entire message". */
const GMAIL_CLIP_BYTES = 100 * 1024;

/**
 * The email as a thumbnail: real renderer output in a scaled, inert iframe.
 *
 * Our own stylesheet is left out — it only carries dark-mode and phone-width
 * overrides, and a thumbnail should show the light desktop email whatever
 * the viewer's settings — but an uploaded email's own CSS is kept, because
 * without it many exported emails look broken.
 */
function thumbnailFor(document: EmailDocument, values?: Record<string, string>): string {
  const { content } = renderDocument(document, { values });
  return (
    `<!DOCTYPE html><html><head><meta charset="utf-8" />` +
    `<style>html,body{margin:0;padding:0;overflow:hidden}` +
    `body{background:${document.theme.pageBackground};padding:16px 0}</style>` +
    `<style>${ownStyles(document)}</style></head>` +
    `<body>${document.blocks.length ? content : ""}</body></html>`
  );
}

function Thumbnail({ document, values, label }: { document: EmailDocument; values?: Record<string, string>; label: string }) {
  const srcDoc = useMemo(() => thumbnailFor(document, values), [document, values]);
  return (
    <iframe
      title={label}
      srcDoc={srcDoc}
      width={FRAME_WIDTH}
      height={1400}
      tabIndex={-1}
      aria-hidden="true"
      loading="lazy"
      sandbox=""
    />
  );
}

/**
 * Every starting point, shown as the email itself rather than as a name:
 * the team's own templates first, then the built-in Cotonex ones.
 */
export function TemplateGallery({ onPick, onClose, values }: Props) {
  const [view, setView] = useState<"browse" | "upload">("browse");
  const [saved, setSaved] = useState<SavedTemplate[] | undefined>();
  const [loadError, setLoadError] = useState<string | undefined>();

  const load = useCallback(() => {
    listSavedTemplates()
      .then((templates) => {
        setSaved(templates);
        setLoadError(undefined);
      })
      .catch((error: unknown) => {
        setSaved([]);
        setLoadError(error instanceof Error ? error.message : String(error));
      });
  }, []);

  useEffect(load, [load]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const builtIn = useMemo(
    () => STARTER_TEMPLATES.map((template) => ({ template, document: template.build() })),
    [],
  );

  const remove = async (template: SavedTemplate) => {
    if (!window.confirm(`Delete “${template.name}” from your templates? Emails already made from it are not affected.`)) {
      return;
    }
    try {
      await deleteSavedTemplate(template.id);
      setSaved((current) => current?.filter((item) => item.id !== template.id));
    } catch (error) {
      setLoadError(error instanceof Error ? error.message : String(error));
    }
  };

  return (
    <div className="gallery" role="dialog" aria-modal="true" aria-label="Choose a template" onClick={onClose}>
      <div className="gallery__panel" onClick={(event) => event.stopPropagation()}>
        {view === "upload" ? (
          <UploadTemplate
            values={values}
            onBack={() => setView("browse")}
            onClose={onClose}
            onUse={(template, didSave) => {
              if (didSave) load();
              onPick(template);
            }}
          />
        ) : (
          <>
            <div className="gallery__head">
              <div>
                <h2 className="gallery__title">Choose a template</h2>
                <p className="gallery__sub">
                  Every word, picture, colour and button can be changed after you pick one.
                </p>
              </div>
              <button type="button" className="gallery__close" onClick={onClose} title="Close">
                <X size={18} strokeWidth={2} />
              </button>
            </div>

            <h3 className="gallery__section">Your templates</h3>
            {loadError && <div className="notice notice--warn gallery__notice">{loadError}</div>}
            <div className="gallery__grid">
              <button type="button" className="gallery__card" onClick={() => setView("upload")}>
                <span className="gallery__thumb gallery__thumb--upload">
                  <span className="gallery__blank">
                    <Upload size={22} strokeWidth={1.8} />
                    Upload your own
                    <small>HTML file or pasted code</small>
                  </span>
                </span>
                <span className="gallery__label">Upload a template</span>
                <span className="gallery__desc">
                  Bring in an email you already made in Sender, Mailchimp or anywhere else.
                </span>
              </button>

              {saved === undefined && <p className="gallery__loading">Loading your templates…</p>}

              {saved?.map((template) => (
                <div key={template.id} className="gallery__item">
                  <button type="button" className="gallery__card" onClick={() => onPick(asStarter(template))}>
                    <span className="gallery__thumb">
                      <Thumbnail document={template.design} values={values} label={template.name} />
                      <span className="gallery__badge">
                        {template.source === "imported" ? "Uploaded" : "Saved"}
                      </span>
                    </span>
                    <span className="gallery__label">{template.name}</span>
                    <span className="gallery__desc">{asStarter(template).description}</span>
                  </button>
                  <button
                    type="button"
                    className="gallery__delete"
                    title={`Delete “${template.name}”`}
                    onClick={() => void remove(template)}
                  >
                    <Trash2 size={14} strokeWidth={2} />
                  </button>
                </div>
              ))}
            </div>

            <h3 className="gallery__section">Cotonex templates</h3>
            <div className="gallery__grid">
              {builtIn.map(({ template, document }) => (
                <button
                  key={template.id}
                  type="button"
                  className="gallery__card"
                  onClick={() => onPick(template)}
                >
                  <span className="gallery__thumb">
                    {document.blocks.length === 0 ? (
                      <span className="gallery__blank">Start from scratch</span>
                    ) : (
                      <Thumbnail document={document} values={values} label={template.label} />
                    )}
                  </span>
                  <span className="gallery__label">{template.label}</span>
                  <span className="gallery__desc">{template.description}</span>
                </button>
              ))}
            </div>
          </>
        )}
      </div>
    </div>
  );
}

/* ------------------------------------------------------------- upload -- */

function UploadTemplate({
  values,
  onBack,
  onClose,
  onUse,
}: {
  values?: Record<string, string>;
  onBack: () => void;
  onClose: () => void;
  onUse: (template: StarterTemplate, didSave: boolean) => void;
}) {
  const fileInput = useRef<HTMLInputElement>(null);
  const [source, setSource] = useState("");
  const [fileName, setFileName] = useState<string | undefined>();
  const [name, setName] = useState("");
  const [subject, setSubject] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | undefined>();

  const imported = useMemo(() => (source.trim() ? importHtml(source) : undefined), [source]);
  const document = useMemo(() => (imported ? documentFromHtml(imported) : undefined), [imported]);

  const warnings = useMemo(() => {
    if (!imported) return [];
    const list = [...imported.warnings];
    if (new Blob([source]).size > GMAIL_CLIP_BYTES) {
      list.push(
        "This email is over 100 KB of HTML. Gmail will cut it off with a “View entire message” link — " +
          "consider simplifying it.",
      );
    }
    return list;
  }, [imported, source]);

  const readFile = async (file: File | undefined) => {
    if (!file) return;
    setError(undefined);
    if (!/\.html?$/i.test(file.name) && file.type !== "text/html") {
      setError("Choose an .html or .htm file — the file you'd get from “Export HTML” or “Download HTML”.");
      return;
    }
    if (file.size > MAX_FILE_BYTES) {
      setError(
        "That file is over 2 MB, which usually means the pictures are packed inside it. Upload the pictures " +
          "separately and use their web addresses in the HTML instead.",
      );
      return;
    }
    const text = await file.text();
    setSource(text);
    setFileName(file.name);
    if (!name.trim()) {
      setName(importHtml(text).title ?? file.name.replace(/\.html?$/i, "").replace(/[-_]+/g, " "));
    }
  };

  const starterFor = (design: EmailDocument): StarterTemplate => ({
    id: "upload",
    label: name.trim() || "Uploaded email",
    description: "Uploaded HTML email.",
    subject: subject.trim() || undefined,
    build: () => design,
  });

  const save = async () => {
    if (!document) return;
    setBusy(true);
    setError(undefined);
    try {
      const saved = await saveTemplate({
        name: name.trim(),
        description: fileName ? `Uploaded from ${fileName}.` : "Uploaded HTML email.",
        subject: subject.trim(),
        design: document,
        source: "imported",
      });
      onUse(asStarter(saved), true);
    } catch (problem) {
      setError(problem instanceof Error ? problem.message : String(problem));
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <div className="gallery__head">
        <div>
          <button type="button" className="gallery__back" onClick={onBack}>
            <ArrowLeft size={15} strokeWidth={2} /> All templates
          </button>
          <h2 className="gallery__title">Upload your own template</h2>
          <p className="gallery__sub">
            Use the HTML file from Sender (“Export HTML”), Mailchimp, or any email you've made. It's saved to Your
            templates so the whole team can reuse it.
          </p>
        </div>
        <button type="button" className="gallery__close" onClick={onClose} title="Close">
          <X size={18} strokeWidth={2} />
        </button>
      </div>

      <div className="upload">
        <div className="upload__form">
          <div className="upload__pick">
            <button type="button" className="builder__templates" onClick={() => fileInput.current?.click()}>
              <FileUp size={15} strokeWidth={2} />
              {fileName ? "Choose a different file" : "Choose an HTML file"}
            </button>
            {fileName && <span className="upload__file">{fileName}</span>}
            <input
              ref={fileInput}
              type="file"
              accept=".html,.htm,text/html"
              hidden
              onChange={(event) => {
                void readFile(event.target.files?.[0]);
                event.target.value = "";
              }}
            />
          </div>

          <label className="ctl">
            <span className="ctl__label">…or paste the HTML code</span>
            <textarea
              className="ctl__area ctl__code upload__code"
              value={source}
              rows={9}
              spellCheck={false}
              placeholder={"<!DOCTYPE html>\n<html>…"}
              onChange={(event) => {
                setSource(event.target.value);
                setFileName(undefined);
              }}
            />
          </label>

          <label className="ctl">
            <span className="ctl__label">Template name</span>
            <input
              className="ctl__input"
              value={name}
              placeholder="e.g. Heimtextil 2027 invitation"
              onChange={(event) => setName(event.target.value)}
            />
          </label>

          <label className="ctl">
            <span className="ctl__label">Subject line (optional)</span>
            <input
              className="ctl__input"
              value={subject}
              placeholder="Filled in when someone uses this template"
              onChange={(event) => setSubject(event.target.value)}
            />
          </label>

          {warnings.length > 0 && (
            <div className="notice notice--warn upload__warnings">
              <strong>Check before sending</strong>
              <ul>
                {warnings.map((warning) => (
                  <li key={warning}>{warning}</li>
                ))}
              </ul>
            </div>
          )}

          {error && <div className="notice notice--warn">{error}</div>}

          <div className="upload__actions">
            <button
              type="button"
              className="builder__send"
              disabled={!document || !name.trim() || busy}
              onClick={() => void save()}
            >
              {busy ? "Saving…" : "Save to my templates and use it"}
            </button>
            <button
              type="button"
              className="upload__once"
              disabled={!document || busy}
              onClick={() => document && onUse(starterFor(document), false)}
            >
              Use once without saving
            </button>
          </div>
          <p className="ctl__hint">
            After it loads you can edit the text in the Custom HTML block, and add Cotonex blocks above or below
            it. The unsubscribe link and tracking are added automatically.
          </p>
        </div>

        <div className="upload__preview">
          <span className="ctl__label">Preview</span>
          <div className="gallery__thumb upload__thumb">
            {document ? (
              <Thumbnail document={document} values={values} label="Uploaded email preview" />
            ) : (
              <span className="gallery__blank">Your email appears here</span>
            )}
          </div>
        </div>
      </div>
    </>
  );
}
