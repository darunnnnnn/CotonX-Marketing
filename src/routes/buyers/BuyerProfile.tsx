/**
 * One buyer, on a page of its own.
 *
 * The list used to unfold a buyer in place, which stacked contact, company,
 * products, status, three tables, every thread and every quote into one
 * table cell. Here the same record is split by the question a reader comes
 * with: who is this (Overview), what have we done with them (Deals), what
 * was actually said (Mail), and how do we know (Evidence). The tab is in
 * the URL, so any of them can be linked to directly.
 */

import { useEffect, useMemo, useState } from "react";
import { Link, useLocation, useParams, useSearchParams } from "react-router";
import {
  ArrowLeft,
  Building2,
  CalendarClock,
  FileText,
  History,
  Globe,
  Inbox,
  LayoutGrid,
  Mail,
  MessageSquare,
  Package,
  PencilLine,
  Phone,
  Quote,
  Receipt,
  ShieldAlert,
  Sparkles,
  Users,
} from "lucide-react";
import { Badge } from "../../components/ui/Badge";
import { marketingConfigured } from "../../lib/marketing/client";
import { buyerAttachments, buyerById, buyerChanges, buyerDetail } from "../../lib/marketing/buyers";
import type { BuyerAttachment, BuyerChange, BuyerDetail, MarketingBuyer } from "../../lib/marketing/buyers";
import { LEAD_SOURCE_LABELS, STAGE_LABELS } from "../../lib/ingestion/trade";
import { Chips, Field, SignIn } from "./buyerUi";
import { STAGE_TONE, date, initials, text, useMarketingSession } from "./buyerFormat";
import { MailPane } from "./MailPane";
import { Timeline } from "./Timeline";
import { ChangeLog, CorrectBuyer } from "./CorrectBuyer";
import { Documents } from "./Attachments";
import "../../styles/table.css";
import "./buyerDatabase.css";
import "./buyerProfile.css";

type Tab = "overview" | "timeline" | "deals" | "mail" | "evidence";

const TABS: { id: Tab; label: string; icon: typeof LayoutGrid }[] = [
  { id: "overview", label: "Overview", icon: LayoutGrid },
  { id: "timeline", label: "Timeline", icon: History },
  { id: "deals", label: "Documents & deals", icon: Receipt },
  { id: "mail", label: "Mail", icon: Mail },
  { id: "evidence", label: "Evidence", icon: Quote },
];

export function BuyerProfile() {
  const [session, setSession] = useMarketingSession();
  const location = useLocation();
  /* The list passes its own filters along, so "All buyers" goes back to
     the view the reader came from rather than a reset list. */
  const listUrl = `/buyers/database${(location.state as { from?: string } | null)?.from ?? ""}`;
  const { buyerId = "" } = useParams();
  const [params, setParams] = useSearchParams();
  const tab = (TABS.some((t) => t.id === params.get("tab")) ? params.get("tab") : "overview") as Tab;

  const [buyer, setBuyer] = useState<MarketingBuyer | null>();
  const [detail, setDetail] = useState<BuyerDetail>();
  const [changes, setChanges] = useState<BuyerChange[]>([]);
  const [files, setFiles] = useState<BuyerAttachment[]>([]);
  const [error, setError] = useState<string>();
  const [editing, setEditing] = useState(false);
  /* Bumped after a correction, to read the buyer back as saved. */
  const [version, setVersion] = useState(0);

  useEffect(() => {
    if (!session || !buyerId) return;
    let live = true;
    Promise.all([buyerById(buyerId), buyerDetail(buyerId), buyerChanges(buyerId), buyerAttachments(buyerId)])
      .then(([who, more, log, attached]) => {
        if (!live) return;
        setBuyer(who);
        setDetail(more);
        setChanges(log);
        setFiles(attached);
      })
      .catch((cause: unknown) => live && setError((cause as Error).message));
    return () => {
      live = false;
    };
  }, [session, buyerId, version]);

  const go = (next: Tab) => {
    /* Changing tab drops the chosen thread: it belongs to the mail tab, and
       carrying it would reopen a stale conversation on the way back. */
    setParams(next === "overview" ? {} : { tab: next }, { state: location.state });
  };

  if (!marketingConfigured) {
    return (
      <div className="page">
        <p className="notice notice--stop">The buyer database project is not configured.</p>
      </div>
    );
  }
  if (session === undefined) return <div className="page">Loading…</div>;
  if (!session) {
    return (
      <div className="page">
        <SignIn onDone={() => setSession(true)} />
      </div>
    );
  }

  const back = (
    <Link className="bp-back" to={listUrl}>
      <ArrowLeft size={14} /> All buyers
    </Link>
  );

  if (error) {
    return (
      <div className="page bp">
        {back}
        <p className="notice notice--stop">{error}</p>
      </div>
    );
  }
  if (buyer === null) {
    return (
      <div className="page bp">
        {back}
        <div className="bp-empty">
          <Users size={28} />
          <p>No buyer with this id.</p>
        </div>
      </div>
    );
  }
  if (!buyer || !detail) {
    return (
      <div className="page bp">
        {back}
        <div className="bp-skeleton" />
      </div>
    );
  }

  const company = buyer.marketing_companies;
  const counts: Record<Tab, number | null> = {
    overview: null,
    timeline: null,
    deals: detail.samples.length + detail.quotations.length + detail.orders.length + files.length,
    mail: detail.threads.length,
    evidence: detail.evidence.length,
  };

  return (
    <div className="page bp">
      <div className="bp-topbar">
        {back}
        <button type="button" className="bp-edit" onClick={() => setEditing(true)}>
          <PencilLine size={14} /> Correct details
        </button>
      </div>

      {editing && (
        <CorrectBuyer
          buyer={buyer}
          onClose={() => setEditing(false)}
          onSaved={() => {
            setEditing(false);
            setVersion((v) => v + 1);
          }}
        />
      )}

      {/* ---------------------------------------------------------- hero -- */}
      <section className="bp-hero">
        <div className="bp-hero__id">
          <span className="bp-avatar" aria-hidden>
            {initials(buyer.full_name, buyer.email)}
          </span>
          <div className="bp-hero__name">
            <h1>{buyer.full_name || buyer.email}</h1>
            <p>
              {[buyer.designation, company?.name ?? company?.domain].filter(Boolean).join(" · ") ||
                "No title or company recorded"}
            </p>
            <div className="bp-hero__tags">
              {buyer.stage && <Badge tone={STAGE_TONE[buyer.stage]}>{STAGE_LABELS[buyer.stage]}</Badge>}
              {buyer.opted_out && (
                <Badge tone="rose">
                  <ShieldAlert size={12} /> Do not email
                </Badge>
              )}
              {buyer.is_buyer === false && <Badge tone="amber">Not judged a buyer</Badge>}
            </div>
          </div>
        </div>

        <ul className="bp-contact">
          <li>
            <Mail size={14} /> <a href={`mailto:${buyer.email}`}>{buyer.email}</a>
          </li>
          {buyer.phone && (
            <li>
              <Phone size={14} /> {buyer.phone}
            </li>
          )}
          {buyer.whatsapp && buyer.whatsapp !== buyer.phone && (
            <li>
              <MessageSquare size={14} /> {buyer.whatsapp}
            </li>
          )}
          {(company?.city || company?.country) && (
            <li>
              <Globe size={14} /> {[company?.city, company?.country].filter(Boolean).join(", ")}
            </li>
          )}
        </ul>

        <dl className="bp-stats">
          <div>
            <dt>First contact</dt>
            <dd>{date(buyer.first_contact_at)}</dd>
          </div>
          <div>
            <dt>Last email</dt>
            <dd>{date(buyer.last_email_at)}</dd>
          </div>
          <div>
            <dt>Conversations</dt>
            <dd>{(buyer.thread_count ?? detail.threads.length).toLocaleString()}</dd>
          </div>
          <div>
            <dt>Messages in / total</dt>
            <dd>
              {(buyer.inbound_count ?? 0).toLocaleString()} / {(buyer.message_count ?? 0).toLocaleString()}
            </dd>
          </div>
        </dl>
      </section>

      {buyer.next_action && (
        <div className="bp-next">
          <CalendarClock size={16} />
          <div>
            <b>Next step</b>
            <span>
              {buyer.next_action}
              {buyer.next_action_owner && buyer.next_action_owner !== "nobody" && ` — ${buyer.next_action_owner}`}
              {buyer.follow_up_at && ` · by ${date(buyer.follow_up_at)}`}
            </span>
          </div>
        </div>
      )}

      {/* ---------------------------------------------------------- tabs -- */}
      <nav className="bp-tabs" role="tablist">
        {TABS.map(({ id, label, icon: Icon }) => (
          <button
            key={id}
            role="tab"
            aria-selected={tab === id}
            className={`bp-tab ${tab === id ? "bp-tab--on" : ""}`}
            onClick={() => go(id)}
          >
            <Icon size={15} />
            {label}
            {counts[id] !== null && <span className="bp-tab__count">{counts[id]!.toLocaleString()}</span>}
          </button>
        ))}
      </nav>

      {tab === "overview" && <Overview buyer={buyer} changes={changes} />}
      {tab === "timeline" && <Timeline buyer={buyer} detail={detail} files={files} />}
      {tab === "deals" && <Deals detail={detail} files={files} buyerId={buyer.id} />}
      {tab === "mail" && <MailPane buyerId={buyer.id} threads={detail.threads} files={files} />}
      {tab === "evidence" && <Evidence detail={detail} />}
    </div>
  );
}

/* ------------------------------------------------------------ overview -- */

function Overview({ buyer, changes }: { buyer: MarketingBuyer; changes: BuyerChange[] }) {
  const company = buyer.marketing_companies;
  return (
    <div className="bp-pane">
      {buyer.summary && (
        <div className="bp-summary">
          <Sparkles size={16} />
          <p>{buyer.summary}</p>
        </div>
      )}

      <div className="bp-grid">
        <section className="bp-card">
          <h3>
            <Users size={15} /> Contact
          </h3>
          <dl className="bd-fields">
            <Field label="Name" value={buyer.full_name} />
            <Field label="Designation" value={buyer.designation} />
            <Field label="Department" value={buyer.department} />
            <Field label="Email" value={buyer.email} />
            <Chips label="Other emails" values={buyer.other_emails} />
            <Field label="Phone" value={buyer.phone} />
            <Field label="WhatsApp" value={buyer.whatsapp} />
            {buyer.shared_address && <Field label="Note" value="Shared / role address, not one person" />}
          </dl>
        </section>

        <section className="bp-card">
          <h3>
            <Building2 size={15} /> Company
          </h3>
          <dl className="bd-fields">
            <Field label="Company" value={company?.name} />
            <Field label="Brand" value={company?.brand} />
            <Field label="Type" value={company?.company_type} />
            <Field label="Website" value={company?.website} />
            <Field label="Domain" value={company?.domain} />
            <Field label="Country" value={company?.country} />
            <Field label="City" value={company?.city} />
            <Field label="Address" value={company?.address} />
          </dl>
          {!company && <p className="bp-none">No company linked.</p>}
        </section>

        <section className="bp-card">
          <h3>
            <Package size={15} /> Product interest
          </h3>
          <dl className="bd-fields">
            <Chips label="Categories" values={buyer.product_categories} />
            <Chips label="Products" values={buyer.products} />
            <Chips label="Materials" values={buyer.materials} />
            <Chips label="GSM / count" values={buyer.gsm} />
            <Chips label="Sizes" values={buyer.sizes} />
            <Chips label="Colours" values={buyer.colours} />
            <Chips label="Prints / designs" values={buyer.prints} />
            <Chips label="Certifications" values={buyer.certifications} />
            <Chips label="Other specs" values={buyer.other_specs} />
          </dl>
          {!buyer.products?.length && !buyer.product_categories?.length && (
            <p className="bp-none">No product details found in the mail.</p>
          )}
        </section>

        <section className="bp-card">
          <h3>
            <CalendarClock size={15} /> Status & history
          </h3>
          <dl className="bd-fields">
            <Field label="Stage" value={buyer.stage ? STAGE_LABELS[buyer.stage] : null} />
            <Chips label="Milestones" values={buyer.stage_tags} />
            <Field label="Why this stage" value={buyer.stage_reason} />
            <Field label="Merchandiser" value={buyer.merchandiser} />
            <Field label="Source" value={buyer.source ? LEAD_SOURCE_LABELS[buyer.source] : null} />
            <Field label="How we know" value={buyer.source_evidence} />
            <Field label="Last reply" value={buyer.last_reply_at ? date(buyer.last_reply_at) : null} />
            <Field label="Last subject" value={buyer.last_subject} />
            <Field label="Found in" value={buyer.first_seen_mailbox} />
            {buyer.opted_out && <Field label="Opted out" value={buyer.opt_out_evidence ?? "Yes — do not email"} />}
            {buyer.is_buyer === false && <Field label="Not a buyer" value={buyer.not_buyer_reason} />}
          </dl>
        </section>
      </div>

      <ChangeLog changes={changes} />
    </div>
  );
}

/* --------------------------------------------------------------- deals -- */

function Deals({ detail, files, buyerId }: { detail: BuyerDetail; files: BuyerAttachment[]; buyerId: string }) {
  return (
    <div className="bp-pane">
      <Documents files={files} buyerId={buyerId} />

      <section className="bp-card">
        <h3>
          <Package size={15} /> Samples <span className="bp-count">{detail.samples.length}</span>
        </h3>
        {detail.samples.length === 0 ? (
          <p className="bp-none">No samples recorded.</p>
        ) : (
          <div className="table-wrap">
            <table className="table">
              <thead>
                <tr>
                  <th>Requested</th>
                  <th>Sent</th>
                  <th>Product</th>
                  <th>Courier / tracking</th>
                  <th>Status</th>
                  <th>Feedback</th>
                </tr>
              </thead>
              <tbody>
                {detail.samples.map((row) => (
                  <tr key={row.id}>
                    <td>{date(row.requested_at)}</td>
                    <td>{date(row.sent_at)}</td>
                    <td>{text(row.product)}</td>
                    <td>
                      {text(row.courier)}
                      {row.tracking ? ` · ${row.tracking}` : ""}
                    </td>
                    <td>{text(row.status)}</td>
                    <td>
                      {text(row.feedback)}
                      {row.pending_changes ? ` · pending: ${row.pending_changes}` : ""}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <section className="bp-card">
        <h3>
          <Receipt size={15} /> Quotations <span className="bp-count">{detail.quotations.length}</span>
        </h3>
        {detail.quotations.length === 0 ? (
          <p className="bp-none">No quotations recorded.</p>
        ) : (
          <div className="table-wrap">
            <table className="table">
              <thead>
                <tr>
                  <th>Requested</th>
                  <th>Sent</th>
                  <th>Ref</th>
                  <th>Product</th>
                  <th>Qty / MOQ</th>
                  <th>Price</th>
                  <th>Valid until</th>
                  <th>Notes</th>
                </tr>
              </thead>
              <tbody>
                {detail.quotations.map((row) => (
                  <tr key={row.id}>
                    <td>{date(row.requested_at)}</td>
                    <td>{date(row.sent_at)}</td>
                    <td>{text(row.reference)}</td>
                    <td>{text(row.product)}</td>
                    <td>
                      {text(row.quantity)}
                      {row.moq ? ` / MOQ ${row.moq}` : ""}
                    </td>
                    <td>
                      {text(row.price)} {row.currency ?? ""}
                    </td>
                    <td>{text(row.valid_until)}</td>
                    <td>{text(row.negotiation_notes)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <section className="bp-card">
        <h3>
          <FileText size={15} /> Orders <span className="bp-count">{detail.orders.length}</span>
        </h3>
        {detail.orders.length === 0 ? (
          <p className="bp-none">No orders recorded.</p>
        ) : (
          <div className="table-wrap">
            <table className="table">
              <thead>
                <tr>
                  <th>PO</th>
                  <th>Date</th>
                  <th>Product</th>
                  <th>Qty</th>
                  <th>Value</th>
                  <th>Status</th>
                  <th>Shipment</th>
                </tr>
              </thead>
              <tbody>
                {detail.orders.map((row) => (
                  <tr key={row.id}>
                    <td>{text(row.po_number)}</td>
                    <td>{date(row.ordered_at)}</td>
                    <td>{text(row.product)}</td>
                    <td>{text(row.quantity)}</td>
                    <td>
                      {text(row.value)} {row.currency ?? ""}
                    </td>
                    <td>{text(row.status)}</td>
                    <td>{text(row.shipment_info)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}

/* ------------------------------------------------------------ evidence -- */

function Evidence({ detail }: { detail: BuyerDetail }) {
  /* Grouped by field, so a value with three independent quotes behind it
     reads as one claim rather than three. */
  const groups = useMemo(() => {
    const byField = new Map<string, BuyerDetail["evidence"]>();
    for (const row of detail.evidence) {
      const list = byField.get(row.field) ?? [];
      list.push(row);
      byField.set(row.field, list);
    }
    return [...byField.entries()];
  }, [detail]);

  if (groups.length === 0) {
    return (
      <div className="bp-empty">
        <Inbox size={28} />
        <p>No evidence quotes stored for this buyer.</p>
      </div>
    );
  }

  return (
    <div className="bp-pane">
      <p className="bp-lede">
        Every value on this page, and the exact line of mail it was read from.
      </p>
      <div className="bd-quotes">
        {groups.map(([field, rows]) => (
          <div className="bp-card bd-quote" key={field}>
            <span className="bd-quote__field">{field.replace(/_/g, " ")}</span>
            {rows.map((row) => (
              <blockquote key={row.id}>
                <b>{row.value}</b>
                {row.quote && <span>“{row.quote}”</span>}
                <cite>
                  {text(row.subject)} · {date(row.message_date)}
                </cite>
              </blockquote>
            ))}
          </div>
        ))}
      </div>
    </div>
  );
}
