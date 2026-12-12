/**
 * Attachments, as a person meets them: a file on a message they can open,
 * and — for the documents that matter commercially — what the model read
 * out of it, always next to the original so it can be checked.
 */

import { useState } from "react";
import { Link } from "react-router";
import {
  Download,
  File,
  FileImage,
  FileSpreadsheet,
  FileText,
  Mail,
  Presentation,
  ShieldQuestion,
} from "lucide-react";
import { attachmentUrl, DOCUMENT_LABELS } from "../../lib/marketing/buyers";
import type { BuyerAttachment, DocumentType } from "../../lib/marketing/buyers";
import { date } from "./buyerFormat";

const sizeOf = (bytes: number | null) =>
  bytes == null
    ? ""
    : bytes < 1024
      ? `${bytes} B`
      : bytes < 1024 * 1024
        ? `${Math.round(bytes / 1024)} KB`
        : `${(bytes / 1024 / 1024).toFixed(1)} MB`;

function FileIcon({ name }: { name: string }) {
  if (/\.pdf$/i.test(name)) return <FileText size={16} />;
  if (/\.(xlsx?|xlsm|csv)$/i.test(name)) return <FileSpreadsheet size={16} />;
  if (/\.(pptx?)$/i.test(name)) return <Presentation size={16} />;
  if (/\.(docx?|txt)$/i.test(name)) return <FileText size={16} />;
  if (/\.(jpe?g|png|gif|webp|tiff?)$/i.test(name)) return <FileImage size={16} />;
  return <File size={16} />;
}

/* The documents a buyer relationship turns on get a colour; the rest don't. */
const TONE: Partial<Record<DocumentType, string>> = {
  purchase_order: "green",
  order_confirmation: "green",
  quotation: "violet",
  proforma_invoice: "violet",
  price_list: "violet",
  internal_order_sheet: "amber",
  specification: "teal",
  artwork: "teal",
};

export function DocBadge({ type }: { type?: DocumentType }) {
  if (!type) return null;
  return <span className={`doc-badge doc-badge--${TONE[type] ?? "neutral"}`}>{DOCUMENT_LABELS[type]}</span>;
}

async function open(file: BuyerAttachment) {
  /* Opened before the await so a pop-up blocker sees it as the click's own
     window, then pointed at the signed link once it exists. */
  const tab = window.open("", "_blank");
  try {
    const url = await attachmentUrl(file.storage_path!, file.filename);
    if (tab) tab.location.href = url;
    else window.location.href = url;
  } catch (cause) {
    tab?.close();
    alert(`Could not open the file: ${(cause as Error).message}`);
  }
}

export function FileChip({ file }: { file: BuyerAttachment }) {
  const [busy, setBusy] = useState(false);
  const stored = file.status === "stored" && file.storage_path;
  const why =
    file.status === "too_large"
      ? "Too large to copy — open the email in Gmail"
      : file.status === "failed"
        ? "Could not be downloaded — open the email in Gmail"
        : "Not copied yet — open the email in Gmail";

  return (
    <button
      type="button"
      className={`file-chip ${stored ? "" : "file-chip--off"}`}
      disabled={!stored || busy}
      title={stored ? `Download ${file.filename}` : why}
      onClick={async () => {
        setBusy(true);
        await open(file);
        setBusy(false);
      }}
    >
      <FileIcon name={file.filename} />
      <span className="file-chip__name">{file.filename}</span>
      <span className="file-chip__meta">{sizeOf(file.size)}</span>
      {file.extracted?.document_type && <DocBadge type={file.extracted.document_type} />}
      {stored && <Download size={13} className="file-chip__dl" />}
    </button>
  );
}

/* --------------------------------------------------------- documents -- */

/* The commercial documents first, then everything else that was read. */
const ORDER: DocumentType[] = [
  "purchase_order",
  "order_confirmation",
  "proforma_invoice",
  "quotation",
  "price_list",
  "internal_order_sheet",
  "specification",
  "invoice",
  "packing_list",
  "artwork",
  "other",
];

export function Documents({ files, buyerId }: { files: BuyerAttachment[]; buyerId: string }) {
  const read = files
    .filter((f) => f.extracted?.document_type)
    .sort(
      (a, b) =>
        ORDER.indexOf(a.extracted!.document_type!) - ORDER.indexOf(b.extracted!.document_type!) ||
        b.sent_at.localeCompare(a.sent_at),
    );
  const unread = files.filter((f) => !f.extracted?.document_type);

  return (
    <section className="bp-card">
      <h3>
        <FileText size={15} /> Documents <span className="bp-count">{files.length}</span>
      </h3>

      {files.length === 0 && (
        <p className="bp-none">
          No attachments in this buyer’s conversations yet. They appear as the mailboxes are scanned.
        </p>
      )}

      <div className="docs">
        {read.map((file) => {
          const e = file.extracted!;
          return (
            <article key={file.id} className="doc">
              <header className="doc__head">
                <DocBadge type={e.document_type} />
                {e.reference && <b>Ref {e.reference}</b>}
                <span className="doc__date">{date(e.document_date || file.sent_at)}</span>
              </header>
              <p className="doc__summary">{e.summary}</p>
              <dl className="doc__facts">
                {e.issued_by && e.issued_by !== "unknown" && (
                  <div>
                    <dt>Issued by</dt>
                    <dd>{e.issued_by === "cotonex" ? "COTONEX" : e.issued_by === "buyer" ? "Buyer" : "Other"}</dd>
                  </div>
                )}
                {e.total && (
                  <div>
                    <dt>Total</dt>
                    <dd>
                      {e.total} {e.currency ?? ""}
                    </dd>
                  </div>
                )}
                {e.moq && (
                  <div>
                    <dt>MOQ</dt>
                    <dd>{e.moq}</dd>
                  </div>
                )}
                {e.delivery && (
                  <div>
                    <dt>Delivery</dt>
                    <dd>{e.delivery}</dd>
                  </div>
                )}
                {e.payment_terms && (
                  <div>
                    <dt>Payment</dt>
                    <dd>{e.payment_terms}</dd>
                  </div>
                )}
              </dl>
              {(e.items?.length ?? 0) > 0 && (
                <table className="doc__items">
                  <thead>
                    <tr>
                      <th>Product</th>
                      <th>Specification</th>
                      <th>Qty</th>
                      <th>Price</th>
                    </tr>
                  </thead>
                  <tbody>
                    {e.items!.slice(0, 8).map((item, i) => (
                      <tr key={i}>
                        <td>{item.product}</td>
                        <td>{item.specification ?? ""}</td>
                        <td>{item.quantity ?? ""}</td>
                        <td>{item.unit_price ?? item.amount ?? ""}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
              {(e.items?.length ?? 0) > 8 && <p className="doc__more">…and {e.items!.length - 8} more lines in the file.</p>}
              <footer className="doc__foot">
                <FileChip file={file} />
                <Link
                  className="tl-link"
                  to={`/buyers/${buyerId}?tab=mail&thread=${encodeURIComponent(file.thread_id)}`}
                >
                  <Mail size={12} /> Read the email
                </Link>
                {e.quotes_checked === false && (
                  <span className="doc__check" title="The model read this PDF directly; its quotes could not be matched against extracted text">
                    <ShieldQuestion size={12} /> check against the original
                  </span>
                )}
              </footer>
            </article>
          );
        })}
      </div>

      {unread.length > 0 && (
        <>
          <p className="doc__other">Other files</p>
          <div className="file-chips">
            {unread.map((file) => (
              <FileChip key={file.id} file={file} />
            ))}
          </div>
        </>
      )}
    </section>
  );
}
