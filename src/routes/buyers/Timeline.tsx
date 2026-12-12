/**
 * The relationship in date order.
 *
 * The client's wording: "Buyer first emailed → COTONEX replied → quotation
 * sent → buyer replied → sample requested → … → PO received", and where it
 * stopped. Every milestone the extraction recorded is placed on one line,
 * with the long silences between them drawn as gaps, because "no reply
 * after quotation" is a gap you can see before it is a status you read.
 *
 * Conversations are off by default: a buyer with three hundred threads
 * would bury six milestones under them.
 */

import { useEffect, useMemo, useState } from "react";
import { Link } from "react-router";
import {
  ClipboardList,
  Flag,
  Hourglass,
  Mail,
  MessageSquare,
  Package,
  Receipt,
  Reply,
  ShoppingBag,
} from "lucide-react";
import { firstMessage } from "../../lib/marketing/buyers";
import type { BuyerAttachment, BuyerDetail, MarketingBuyer, MarketingMessage } from "../../lib/marketing/buyers";
import { STAGE_LABELS } from "../../lib/ingestion/trade";
import { date } from "./buyerFormat";

type Kind = "start" | "quote" | "sample" | "order" | "sheet" | "thread" | "reply" | "now";

type Event = {
  at: string;
  kind: Kind;
  title: string;
  detail?: string;
  threadId?: string;
};

const ICON: Record<Kind, typeof Mail> = {
  start: Flag,
  quote: Receipt,
  sample: Package,
  order: ShoppingBag,
  sheet: ClipboardList,
  thread: MessageSquare,
  reply: Reply,
  now: Hourglass,
};

/* A silence this long between two events is drawn, not just implied. Sixty
   days is about a buying cycle; shorter gaps are ordinary back-and-forth. */
const GAP_DAYS = 60;
const DAY = 86_400_000;

const join = (...parts: (string | null | undefined)[]) => parts.filter((p) => p && p.trim()).join(" · ");

function describeGap(days: number) {
  if (days >= 365) {
    const years = Math.round(days / 36.5) / 10;
    return `${years} year${years === 1 ? "" : "s"} with nothing recorded`;
  }
  const months = Math.round(days / 30);
  return `${months} month${months === 1 ? "" : "s"} with nothing recorded`;
}

export function Timeline({
  buyer,
  detail,
  files,
}: {
  buyer: MarketingBuyer;
  detail: BuyerDetail;
  files: BuyerAttachment[];
}) {
  const [first, setFirst] = useState<MarketingMessage | null>();
  const [showThreads, setShowThreads] = useState(false);
  /* Read once, when the page opens: "four months since the last email"
     should not shift under the reader as other state re-renders. */
  const [now] = useState(() => Date.now());

  useEffect(() => {
    let live = true;
    firstMessage(buyer.id)
      .then((row) => live && setFirst(row))
      .catch(() => live && setFirst(null));
    return () => {
      live = false;
    };
  }, [buyer.id]);

  const events = useMemo(() => {
    const list: Event[] = [];

    if (first) {
      list.push({
        at: first.sent_at,
        kind: "start",
        title: first.inbound ? "Buyer contacted COTONEX first" : "COTONEX contacted the buyer first",
        detail: join(first.subject, first.inbound ? `from ${first.from_email}` : `from ${first.mailbox}`),
        threadId: first.thread_id,
      });
    } else if (buyer.first_contact_at) {
      list.push({ at: buyer.first_contact_at, kind: "start", title: "First contact" });
    }

    for (const q of detail.quotations) {
      if (q.requested_at)
        list.push({ at: q.requested_at, kind: "quote", title: "Quotation requested", detail: join(q.product, q.quantity) });
      if (q.sent_at)
        list.push({
          at: q.sent_at,
          kind: "quote",
          title: "Quotation sent",
          detail: join(q.reference, q.product, q.price && `${q.price} ${q.currency ?? ""}`.trim(), q.moq && `MOQ ${q.moq}`),
        });
    }

    for (const s of detail.samples) {
      if (s.requested_at)
        list.push({ at: s.requested_at, kind: "sample", title: "Sample requested", detail: join(s.product) });
      if (s.sent_at)
        list.push({
          at: s.sent_at,
          kind: "sample",
          title: "Sample sent",
          detail: join(s.product, s.courier, s.tracking, s.feedback && `feedback: ${s.feedback}`),
        });
    }

    for (const o of detail.orders) {
      if (!o.ordered_at) continue;
      /* A buyer's PO and COTONEX's own order sheet are different events, and
         the client asked for them never to be confused: only a PO number or
         an explicit confirmation is called an order received. */
      list.push({
        at: o.ordered_at,
        kind: "order",
        title: o.po_number ? `Buyer PO ${o.po_number} received` : o.confirmed ? "Order confirmed" : "Order discussed",
        detail: join(o.product, o.quantity, o.value && `${o.value} ${o.currency ?? ""}`.trim(), o.status),
      });
    }

    /* Documents read from attachments. A buyer's PO and COTONEX's own order
       sheet are different events and are never given the same name. */
    for (const f of files) {
      const e = f.extracted;
      if (!e?.document_type) continue;
      const at = e.document_date && /^\d{4}-\d{2}-\d{2}/.test(e.document_date) ? e.document_date : f.sent_at;
      const detail = join(e.reference && `Ref ${e.reference}`, e.total && `${e.total} ${e.currency ?? ""}`.trim(), f.filename);
      const from = e.issued_by === "buyer" ? "buyer" : e.issued_by === "cotonex" ? "cotonex" : null;
      let event: Omit<Event, "at" | "detail" | "threadId"> | null = null;
      switch (e.document_type) {
        case "purchase_order":
          event = { kind: "order", title: from === "cotonex" ? "Purchase order document (issued by COTONEX)" : "Buyer PO received — document" };
          break;
        case "order_confirmation":
          event = { kind: "order", title: "Order confirmation — document" };
          break;
        case "internal_order_sheet":
          event = { kind: "sheet", title: "Internal order sheet created (not a buyer PO)" };
          break;
        case "quotation":
        case "proforma_invoice":
        case "price_list":
          event = {
            kind: "quote",
            title: `${e.document_type === "price_list" ? "Price list" : e.document_type === "quotation" ? "Quotation" : "Proforma invoice"} ${f.inbound ? "received" : "sent"} — document`,
          };
          break;
        case "specification":
          event = { kind: "sample", title: `Specification ${f.inbound ? "received" : "sent"} — document` };
          break;
      }
      if (event) list.push({ ...event, at, detail, threadId: f.thread_id });
    }

    if (showThreads) {
      for (const t of detail.threads) {
        if (!t.first_at) continue;
        list.push({
          at: t.first_at,
          kind: "thread",
          title: t.subject || "(no subject)",
          detail: join(`${t.inbound_count ?? 0} in / ${t.outbound_count ?? 0} out`, t.outcome),
          threadId: t.thread_id,
        });
      }
    }

    if (buyer.last_reply_at) {
      list.push({ at: buyer.last_reply_at, kind: "reply", title: "Buyer's last reply" });
    }

    list.sort((a, b) => a.at.localeCompare(b.at));
    return list;
  }, [first, buyer, detail, files, showThreads]);

  /* Grouped by year, with a gap marker wherever the line goes quiet. */
  const years = useMemo(() => {
    const out: { year: string; items: (Event | { gap: number })[] }[] = [];
    let previous: number | null = null;
    for (const event of events) {
      const year = event.at.slice(0, 4);
      if (out.at(-1)?.year !== year) out.push({ year, items: [] });
      const at = new Date(event.at).getTime();
      if (previous !== null && (at - previous) / DAY >= GAP_DAYS) {
        out.at(-1)!.items.push({ gap: Math.round((at - previous) / DAY) });
      }
      out.at(-1)!.items.push(event);
      previous = at;
    }
    return out;
  }, [events]);

  const sinceLast = buyer.last_email_at
    ? Math.round((now - new Date(buyer.last_email_at).getTime()) / DAY)
    : null;

  return (
    <div className="bp-pane">
      <div className="tl-bar">
        <p className="bp-lede">
          Every dated milestone found in the mail, oldest first. Each earlier step stays on the line,
          whatever the current status says.
        </p>
        <button
          type="button"
          className={`bd-toggle ${showThreads ? "bd-toggle--on" : ""}`}
          aria-pressed={showThreads}
          onClick={() => setShowThreads((on) => !on)}
        >
          Show all {detail.threads.length} conversations
        </button>
      </div>

      {first === undefined && <div className="bp-skeleton" />}

      {first !== undefined && (
        <ol className="tl">
          {years.map(({ year, items }) => (
            <li key={year} className="tl-year">
              <span className="tl-year__label">{year}</span>
              <ol>
                {items.map((item, index) =>
                  "gap" in item ? (
                    <li key={`gap-${index}`} className="tl-gap">
                      {describeGap(item.gap)}
                    </li>
                  ) : (
                    <li key={`${item.kind}-${item.at}-${index}`} className={`tl-item tl-item--${item.kind}`}>
                      <span className="tl-dot">
                        {(() => {
                          const Icon = ICON[item.kind];
                          return <Icon size={13} />;
                        })()}
                      </span>
                      <div className="tl-body">
                        <div className="tl-head">
                          <b>{item.title}</b>
                          <time>{date(item.at)}</time>
                        </div>
                        {item.detail && <p>{item.detail}</p>}
                        {item.threadId && (
                          <Link
                            className="tl-link"
                            to={`/buyers/${buyer.id}?tab=mail&thread=${encodeURIComponent(item.threadId)}`}
                          >
                            <Mail size={12} /> Read the mail
                          </Link>
                        )}
                      </div>
                    </li>
                  ),
                )}
              </ol>
            </li>
          ))}

          {/* Where it stands now — the "stopped after" the client asked for,
              kept apart from the history so it is never mistaken for one more
              event in it. */}
          <li className="tl-year">
            <span className="tl-year__label">Now</span>
            <ol>
              {sinceLast !== null && sinceLast >= GAP_DAYS && (
                <li className="tl-gap">{describeGap(sinceLast).replace("with nothing recorded", "since the last email")}</li>
              )}
              <li className="tl-item tl-item--now">
                <span className="tl-dot">
                  <Hourglass size={13} />
                </span>
                <div className="tl-body">
                  <div className="tl-head">
                    <b>{buyer.stage ? STAGE_LABELS[buyer.stage] : "No status recorded"}</b>
                    <time>last email {date(buyer.last_email_at)}</time>
                  </div>
                  {buyer.stage_reason && <p>{buyer.stage_reason}</p>}
                  {buyer.next_action && <p className="tl-next">Next: {buyer.next_action}</p>}
                </div>
              </li>
            </ol>
          </li>
        </ol>
      )}
    </div>
  );
}
