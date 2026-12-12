import { useRef, useState } from "react";
import { ArrowLeft, ArrowRight, Link2, Shuffle } from "lucide-react";
import { Card } from "../../components/ui/Card";
import { Button } from "../../components/ui/Button";
import { Badge } from "../../components/ui/Badge";
import {
  extractLinks,
  fillTags,
  unknownTags,
  usedTags,
} from "../../lib/campaign/broadcast";
import { exampleFields, fieldCoverage, resolveFields } from "../../lib/campaign/mergeFields";
import type { MergeSource } from "../../lib/campaign/mergeFields";
import { FieldPicker } from "./FieldPicker";

import { EmailBuilder } from "./builder/EmailBuilder";
import { asDocument, emptyDocument } from "../../lib/email/blocks";
import type { EmailDocument } from "../../lib/email/blocks";
import { documentText, renderDocument } from "../../lib/email/render";
import { sendTestEmail } from "../../lib/sending/serverSend";
import type { Audience } from "../../lib/campaign/audience";
import type { Broadcast } from "../../lib/domain/types";

type Props = {
  broadcast: Broadcast;
  audience: Audience;
  onChange: (changes: Partial<Broadcast>) => void;
  onBack: () => void;
  onNext: () => void;
};

export function ComposeStep({ broadcast, audience, onChange, onBack, onNext }: Props) {
  const bodyRef = useRef<HTMLTextAreaElement>(null);
  /* Which recipient the preview is rendered against. Flipping through real
     recipients is the only way to catch a merge field that reads badly for
     the half of the database that has no contact name. */
  const [previewIndex, setPreviewIndex] = useState(0);

  const recipients = audience.recipients;
  const sample = recipients[previewIndex % Math.max(recipients.length, 1)];

  const senderDetails = {
    fromName: broadcast.fromName,
    fromEmail: broadcast.fromEmail,
    replyTo: broadcast.replyTo,
  };

  const values = sample
    ? resolveFields({
        contact: sample.contact,
        company: sample.company,
        intelligence: sample.intelligence,
        sender: senderDetails,
      })
    : exampleFields();

  /* A designed broadcast keeps its text in blocks, so the tag warnings below
     have to scan the document rather than `body` — which on a design is the
     generated plain-text part and would double-count every tag.

     Declared here, above everything that reads it. */
  const design = asDocument(broadcast.design);
  const scanned = design
    ? { subject: broadcast.subject, body: documentText(design), preheader: broadcast.preheader }
    : broadcast;

  /* Coverage across the whole audience, not just the previewed recipient.
     A personalised line that works for the buyer on screen and falls back
     for eight thousand others is the failure this is here to catch, and it
     is invisible from flipping through recipients one at a time. */
  const coverage = fieldCoverage(
    usedTags(scanned),
    recipients.map(
      (row): MergeSource => ({
        contact: row.contact,
        company: row.company,
        intelligence: row.intelligence,
        sender: senderDetails,
      }),
    ),
  ).filter((entry) => entry.total > 0 && entry.filled < entry.total);

  const preview = {
    subject: fillTags(broadcast.subject, values) || "(no subject yet)",
    body: fillTags(broadcast.body, values) || "(nothing written yet)",
    preheader: broadcast.preheader ? fillTags(broadcast.preheader, values) : undefined,
  };

  const missing = unknownTags(scanned);
  const links = extractLinks(broadcast.body);

  /**
   * Inserts a tag where the cursor is, rather than at the end. Appending
   * would mean dragging every tag into place by hand, which is exactly the
   * friction that stops people personalising at all.
   */
  const insertTag = (tag: string) => {
    const field = bodyRef.current;
    const token = `{{${tag}}}`;

    if (!field) {
      onChange({ body: `${broadcast.body}${token}` });
      return;
    }

    const start = field.selectionStart ?? broadcast.body.length;
    const end = field.selectionEnd ?? start;
    const next = broadcast.body.slice(0, start) + token + broadcast.body.slice(end);
    onChange({ body: next });

    /* Put the cursor after what was just inserted, on the next frame, once
       React has written the new value back into the field. */
    requestAnimationFrame(() => {
      field.focus();
      field.setSelectionRange(start + token.length, start + token.length);
    });
  };

  return (
    /* The designer needs the whole width — it already is the preview, and the
       side-by-side layout would leave it a half-width column with three panes
       in it. A plain-text broadcast keeps the original two columns. */
    <div className={design ? "stack" : "split"}>
      <div className="stack">
        <Card title="The message">
          <div className="field-stack">
            <div className="field-row">
              <div className="field">
                <label className="field__label" htmlFor="bc-name">
                  Broadcast name
                </label>
                <input
                  id="bc-name"
                  className="field__input"
                  placeholder="Spring organic range — Turkey"
                  value={broadcast.name}
                  onChange={(event) => onChange({ name: event.target.value })}
                />
                <span className="field__hint">Internal only. Buyers never see this.</span>
              </div>

              <div className="field">
                <label className="field__label" htmlFor="bc-from-name">
                  From name
                </label>
                <input
                  id="bc-from-name"
                  className="field__input"
                  placeholder="Cotonex Sourcing"
                  value={broadcast.fromName ?? ""}
                  onChange={(event) => onChange({ fromName: event.target.value })}
                />
              </div>
            </div>

            <div className="field-row">
              <div className="field">
                <label className="field__label" htmlFor="bc-from-email">
                  From address
                </label>
                <input
                  id="bc-from-email"
                  className="field__input"
                  type="email"
                  placeholder="sales@cotonex.com"
                  value={broadcast.fromEmail ?? ""}
                  onChange={(event) => onChange({ fromEmail: event.target.value })}
                />
                <span className="field__hint">
                  Must be on an authenticated sending domain.
                </span>
              </div>

              <div className="field">
                <label className="field__label" htmlFor="bc-reply-to">
                  Reply-to
                </label>
                <input
                  id="bc-reply-to"
                  className="field__input"
                  type="email"
                  placeholder="Same as the from address"
                  value={broadcast.replyTo ?? ""}
                  onChange={(event) => onChange({ replyTo: event.target.value })}
                />
                <span className="field__hint">Where a buyer&rsquo;s reply lands.</span>
              </div>
            </div>

            <div className="field">
              <label className="field__label" htmlFor="bc-subject">
                Subject line
              </label>
              <input
                id="bc-subject"
                className="field__input"
                placeholder="{{company_name}} — our new GOTS-certified range"
                value={broadcast.subject}
                onChange={(event) => onChange({ subject: event.target.value })}
              />
              <span className="field__hint">
                {broadcast.subject.length} characters
                {broadcast.subject.length > 60 &&
                  " — most phone clients cut off around 60"}
              </span>
            </div>

            <div className="field">
              <label className="field__label" htmlFor="bc-preheader">
                Preview text
              </label>
              <input
                id="bc-preheader"
                className="field__input"
                placeholder="The line shown after the subject in the inbox"
                value={broadcast.preheader ?? ""}
                onChange={(event) => onChange({ preheader: event.target.value })}
              />
            </div>

            <div className="field">
              <div className="row-between" style={{ marginBottom: "var(--s-2)" }}>
                <label className="field__label" htmlFor="bc-body">
                  Message
                </label>
                <span className="ctl__group">
                  <button
                    type="button"
                    className={design ? "ctl__seg" : "ctl__seg is-on"}
                    aria-pressed={!design}
                    onClick={() => {
                      if (!design) return;
                      const ok = window.confirm(
                        "Switch to plain text? What sends will be the text box, not the design.",
                      );
                      if (ok) onChange({ design: undefined });
                    }}
                  >
                    Plain text
                  </button>
                  <button
                    type="button"
                    className={design ? "ctl__seg is-on" : "ctl__seg"}
                    aria-pressed={Boolean(design)}
                    onClick={() => {
                      if (!design) onChange({ design: emptyDocument() });
                    }}
                  >
                    Designed
                  </button>
                </span>
              </div>

              {design ? (
                <EmailBuilder
                  document={design}
                  values={sample ? values : undefined}
                  onChange={(next: EmailDocument) => {
                    /* The plain-text part is regenerated on every edit, so
                       `body` can never drift from the blocks and the text
                       alternative is always the message that was designed. */
                    onChange({ design: next, body: renderDocument(next).text });
                  }}
                  onSendTest={
                    broadcast.id ? (to) => sendTestEmail(broadcast.id, to) : undefined
                  }
                  subject={broadcast.subject}
                  onApplyTemplate={(next, template) =>
                    /* A template's subject is a suggestion: it fills an empty
                       subject line and never overwrites one already written. */
                    onChange({
                      design: next,
                      body: renderDocument(next).text,
                      ...(!broadcast.subject.trim() && template.subject
                        ? { subject: template.subject }
                        : {}),
                    })
                  }
                />
              ) : (
                <>
                  <FieldPicker values={sample ? values : undefined} onInsert={insertTag} />
                  <textarea
                    id="bc-body"
                    ref={bodyRef}
                    className="field__textarea"
                    placeholder={"Hi {{first_name}},\n\nI am writing from Cotonex…"}
                    value={broadcast.body}
                    onChange={(event) => onChange({ body: event.target.value })}
                  />
                </>
              )}
            </div>

            {coverage.length > 0 && (
              <div className="notice notice--warn">
                <span>
                  <strong>Not every buyer has these.</strong>{" "}
                  {coverage
                    .map(
                      (entry) =>
                        `${entry.label}: ${entry.filled.toLocaleString()} of ` +
                        `${entry.total.toLocaleString()}` +
                        (entry.fallback ? ` (the rest get “${entry.fallback}”)` : " (the rest get nothing)"),
                    )
                    .join("; ")}
                  .
                </span>
              </div>
            )}

            {missing.length > 0 && (
              <div className="notice notice--warn">
                <span>
                  <strong>Nothing will fill these.</strong> {missing.map((tag) => `{{${tag}}}`).join(", ")}{" "}
                  will reach buyers exactly as written. Use one of the buttons above
                  instead.
                </span>
              </div>
            )}
          </div>
        </Card>

        <div className="row-between">
          <Button onClick={onBack}>
            <ArrowLeft size={16} strokeWidth={2} />
            Back to audience
          </Button>
          <Button variant="primary" onClick={onNext}>
            Review and send
            <ArrowRight size={16} strokeWidth={2} />
          </Button>
        </div>
      </div>

      <div className="stack" hidden={Boolean(design)}>
        <Card
          title="Preview"
          action={
            recipients.length > 1 && (
              <button
                className="card__action"
                onClick={() => setPreviewIndex((index) => (index + 1) % recipients.length)}
                title="Preview against another recipient"
              >
                <Shuffle size={14} strokeWidth={2} /> Another recipient
              </button>
            )
          }
        >
          <div className="email-preview">
            <div className="email-preview__head">
              <div className="email-preview__from">
                {broadcast.fromName || "Your company"} &lt;
                {broadcast.fromEmail || "not set"}&gt;
              </div>
              <div className="email-preview__subject">{preview.subject}</div>
              {preview.preheader && (
                <div className="email-preview__preheader">{preview.preheader}</div>
              )}
            </div>
            <pre className="email-preview__body">{preview.body}</pre>
          </div>

          <p className="field__hint" style={{ marginTop: "var(--s-3)" }}>
            {sample
              ? `As ${sample.contact.name ?? sample.contact.email} at ${
                  sample.company?.name ?? "their company"
                } will see it.`
              : "No recipients selected, so this uses example values."}
          </p>
        </Card>

        {links.length > 0 && (
          <Card title="Links in this message">
            <p className="field__hint" style={{ marginBottom: "var(--s-3)" }}>
              Clicks on each of these are counted separately in the report.
            </p>
            {links.map((url) => (
              <div className="kv" key={url}>
                <span className="kv__k" style={{ display: "flex", gap: "var(--s-2)" }}>
                  <Link2 size={14} strokeWidth={2} />
                  <span className="link-url">{url}</span>
                </span>
              </div>
            ))}
          </Card>
        )}

        <Card title="Going to">
          <div className="kv">
            <span className="kv__k">Recipients</span>
            <span className="kv__v">{recipients.length.toLocaleString()}</span>
          </div>
          <div className="kv">
            <span className="kv__k">Countries</span>
            <span className="kv__v">{audience.byCountry.length}</span>
          </div>
          <div style={{ marginTop: "var(--s-3)", display: "flex", gap: 4, flexWrap: "wrap" }}>
            {audience.byCountry.slice(0, 12).map((country) => (
              <Badge key={country.code} tone="neutral">
                {country.code} {country.count}
              </Badge>
            ))}
          </div>
        </Card>
      </div>
    </div>
  );
}
