import { marketing } from "./client";
import type { BuyerStage, LeadSource } from "../ingestion/trade";

/* The shape the extraction wrote, read back. Field names are the database
   column names on purpose: a reader comparing this page against the table
   should not have to translate. */

export type MarketingCompany = {
  id: string;
  domain: string;
  name: string | null;
  brand: string | null;
  website: string | null;
  company_type: string | null;
  country: string | null;
  country_code: string | null;
  city: string | null;
  address: string | null;
};

export type MarketingBuyer = {
  id: string;
  email: string;
  company_id: string | null;
  full_name: string | null;
  designation: string | null;
  department: string | null;
  phone: string | null;
  whatsapp: string | null;
  other_emails: string[] | null;
  shared_address: boolean | null;
  stage: BuyerStage | null;
  stage_tags: string[] | null;
  stage_reason: string | null;
  first_contact_at: string | null;
  last_email_at: string | null;
  last_reply_at: string | null;
  last_subject: string | null;
  summary: string | null;
  thread_count: number | null;
  message_count: number | null;
  inbound_count: number | null;
  product_categories: string[] | null;
  products: string[] | null;
  materials: string[] | null;
  gsm: string[] | null;
  sizes: string[] | null;
  colours: string[] | null;
  prints: string[] | null;
  other_specs: string[] | null;
  certifications: string[] | null;
  source: LeadSource | null;
  source_evidence: string | null;
  next_action: string | null;
  next_action_owner: string | null;
  follow_up_at: string | null;
  merchandiser: string | null;
  opted_out: boolean | null;
  opt_out_evidence: string | null;
  is_buyer: boolean | null;
  /* Derived by marketing_refresh_derived() after each extraction. */
  initiated_by: "buyer" | "cotonex" | null;
  quotation_sent_at: string | null;
  sample_requested_at: string | null;
  sample_sent_at: string | null;
  order_received_at: string | null;
  order_count: number | null;
  waiting_on: "buyer" | "cotonex" | null;
  /* Fields a person corrected; the next scan leaves them alone. */
  locked_fields: string[] | null;
  not_buyer_reason: string | null;
  first_seen_mailbox: string | null;
  marketing_companies: MarketingCompany | null;
};

export type MarketingEvidence = {
  id: string;
  field: string;
  value: string | null;
  quote: string | null;
  subject: string | null;
  message_date: string | null;
  extractor: string | null;
};

export type MarketingThread = {
  id: string;
  /* Gmail's own thread id, not this row's. It is what the original
     messages are keyed by, so the reader needs it. */
  thread_id: string;
  subject: string | null;
  first_at: string | null;
  last_at: string | null;
  message_count: number | null;
  inbound_count: number | null;
  outbound_count: number | null;
  topics: string[] | null;
  outcome: string | null;
  summary: string | null;
};

export type MarketingSample = {
  id: string;
  requested_at: string | null;
  sent_at: string | null;
  product: string | null;
  courier: string | null;
  tracking: string | null;
  status: string | null;
  feedback: string | null;
  pending_changes: string | null;
};

export type MarketingQuotation = {
  id: string;
  requested_at: string | null;
  sent_at: string | null;
  reference: string | null;
  product: string | null;
  quantity: string | null;
  moq: string | null;
  price: string | null;
  currency: string | null;
  valid_until: string | null;
  negotiation_notes: string | null;
};

export type MarketingOrder = {
  id: string;
  po_number: string | null;
  ordered_at: string | null;
  product: string | null;
  quantity: string | null;
  value: string | null;
  currency: string | null;
  status: string | null;
  shipment_info: string | null;
  confirmed: boolean | null;
};

/** Everything the detail panel shows, in one round of requests. */
/* One original email, as it was sent or received. Read from
   marketing_buyer_messages, a view that exposes only the threads already
   attached to a buyer — the underlying table holds every message in every
   scanned mailbox, including internal and personal mail, and stays
   unreadable from the browser. */
export type MarketingMessage = {
  id: string;
  thread_id: string;
  mailbox: string;
  from_email: string;
  from_name: string | null;
  to_emails: string[] | null;
  cc_emails: string[] | null;
  subject: string | null;
  sent_at: string;
  inbound: boolean;
  body: string | null;
};

export type BuyerDetail = {
  evidence: MarketingEvidence[];
  threads: MarketingThread[];
  samples: MarketingSample[];
  quotations: MarketingQuotation[];
  orders: MarketingOrder[];
};

/* The quick views of requirements §5, each a plain filter over columns
   that marketing_refresh_derived() keeps current. */
export const QUICK_VIEWS = [
  { id: "all", label: "All buyers", count: "buyers" },
  { id: "buyer_first", label: "Contacted us first", count: "buyer_first" },
  { id: "cotonex_first", label: "We contacted first", count: "cotonex_first" },
  { id: "quotation_sent", label: "Quotation sent", count: "quotations_sent" },
  { id: "no_reply_after_quote", label: "No reply after quotation", count: "no_reply_after_quote" },
  { id: "samples_in_development", label: "Samples in development", count: "samples_in_development" },
  { id: "feedback_pending", label: "Sample sent · feedback pending", count: "feedback_pending" },
  { id: "orders", label: "Orders received", count: "orders_received" },
  { id: "repeat", label: "Repeat buyers", count: "repeat_buyers" },
  { id: "inactive", label: "Stopped / inactive", count: "inactive" },
  { id: "follow_ups_due", label: "Follow-ups due", count: "follow_ups_due" },
] as const;

export type QuickView = (typeof QUICK_VIEWS)[number]["id"];

export type DashboardCounts = {
  buyers: number;
  buyer_first: number;
  cotonex_first: number;
  quotations_sent: number;
  no_reply_after_quote: number;
  samples_in_development: number;
  samples_sent: number;
  feedback_pending: number;
  orders_received: number;
  repeat_buyers: number;
  inactive: number;
  follow_ups_due: number;
  no_reply_contacts: number;
  inactivity_days: number;
};

export type MailboxCoverage = {
  mailbox: string;
  active: boolean;
  earliest: string | null;
  latest: string | null;
  messages: number;
  last_synced: string | null;
  last_status: string | null;
};

export type BuyerQuery = {
  search?: string;
  stage?: BuyerStage | "all";
  mailbox?: string;
  country?: string;
  /* Twelve thousand rows include everyone ever copied on a thread, most of
     whom the model could say nothing about. On by default, because a list
     that opens on eleven thousand blank rows reads as broken. */
  wroteOnly?: boolean;
  namedOnly?: boolean;
  view?: QuickView;
  merchandiser?: string;
  product?: string;
  /** last email on or after / before, YYYY-MM-DD */
  from?: string;
  to?: string;
  /** whose turn it is: the buyer's (we wrote last) or ours (they did) */
  waitingOn?: "any" | "buyer" | "cotonex";
  /** exclude contacts the extraction judged not to be buyers; on by default */
  buyersOnly?: boolean;
  /** needed by the "inactive" view */
  inactivityDays?: number;
  offset?: number;
  limit?: number;
};

/* A plain embed is a left join: rows with no company still come back, which
   is what the list wants. Filtering on a column inside that embed is the
   exception — PostgREST does not drop the non-matching rows, it returns them
   with the embed nulled, so asking for Denmark gave back the whole table
   with most of the company cells blank. !inner makes it a real inner join. */
const SELECT = "*, marketing_companies(*)";
const SELECT_BY_COMPANY = "*, marketing_companies!inner(*)";

/* Postgrest wants its or() filters comma-separated, and a comma inside a
   search term would split the filter into nonsense. */
const escape = (term: string) => term.replace(/[,()]/g, " ").trim();

const nextDay = (day: string) => {
  const d = new Date(`${day}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + 1);
  return d.toISOString();
};

function build(query: BuyerQuery) {
  const byCountry = Boolean(query.country && query.country !== "all");
  let q = marketing
    .from("marketing_buyers")
    .select(byCountry ? SELECT_BY_COMPANY : SELECT, { count: "exact" });

  if (query.wroteOnly !== false) q = q.gt("inbound_count", 0);
  if (query.namedOnly) q = q.not("full_name", "is", null);
  if (query.stage && query.stage !== "all") q = q.eq("stage", query.stage);
  if (query.mailbox && query.mailbox !== "all") q = q.eq("first_seen_mailbox", query.mailbox);
  if (byCountry) q = q.eq("marketing_companies.country", query.country!);
  if (query.merchandiser && query.merchandiser !== "all") q = q.eq("merchandiser", query.merchandiser);
  if (query.from) q = q.gte("last_email_at", query.from);
  if (query.to) q = q.lt("last_email_at", nextDay(query.to));
  if (query.waitingOn && query.waitingOn !== "any") q = q.eq("waiting_on", query.waitingOn);
  /* is_buyer is null for contacts never judged, so "not false" keeps them. */
  if (query.buyersOnly !== false) q = q.not("is_buyer", "is", false);

  const product = escape(query.product ?? "").toLowerCase();
  if (product) q = q.ilike("product_text", `*${product}*`);

  switch (query.view) {
    case "buyer_first":
      q = q.eq("initiated_by", "buyer");
      break;
    case "cotonex_first":
      q = q.eq("initiated_by", "cotonex");
      break;
    case "quotation_sent":
      q = q.not("quotation_sent_at", "is", null);
      break;
    case "no_reply_after_quote":
      q = q.eq("no_reply_after_quote", true);
      break;
    case "samples_in_development":
      q = q.not("sample_requested_at", "is", null).is("sample_sent_at", null);
      break;
    case "feedback_pending":
      q = q.eq("sample_feedback_pending", true);
      break;
    case "orders":
      q = q.not("order_received_at", "is", null);
      break;
    case "repeat":
      q = q.or("order_count.gte.2,stage.eq.repeat_buyer");
      break;
    case "inactive": {
      const cutoff = new Date(Date.now() - (query.inactivityDays ?? 90) * 86_400_000).toISOString();
      q = q.lt("last_email_at", cutoff);
      break;
    }
    case "follow_ups_due":
      q = q.lte("follow_up_at", new Date().toISOString());
      break;
  }

  const term = escape(query.search ?? "");
  if (term) {
    q = q.or(
      [
        `email.ilike.*${term}*`,
        `full_name.ilike.*${term}*`,
        `designation.ilike.*${term}*`,
        `phone.ilike.*${term}*`,
        `last_subject.ilike.*${term}*`,
      ].join(","),
    );
  }

  return q;
}

export async function listBuyers(query: BuyerQuery) {
  const offset = query.offset ?? 0;
  const limit = query.limit ?? 50;

  /* Ordered so the contacts worth reading come first: the people who wrote
     most, then the most recent. Sorting by name would bury a buyer who sent
     forty emails under a stranger whose signature happened to parse. */
  const { data, error, count } = await build(query)
    .order("inbound_count", { ascending: false, nullsFirst: false })
    .order("last_email_at", { ascending: false, nullsFirst: false })
    .range(offset, offset + limit - 1);

  if (error) throw new Error(error.message);
  return { buyers: (data ?? []) as unknown as MarketingBuyer[], total: count ?? 0 };
}

/* One buyer, by id, with the company embedded — what the mail page needs to
   put a name and a country in its header without loading the whole list. */
export async function buyerById(buyerId: string): Promise<MarketingBuyer | null> {
  const { data, error } = await marketing
    .from("marketing_buyers")
    .select(SELECT)
    .eq("id", buyerId)
    .maybeSingle();
  if (error) throw new Error(error.message);
  return (data as MarketingBuyer) ?? null;
}

export async function buyerDetail(buyerId: string): Promise<BuyerDetail> {
  const table = <T>(name: string, order: string, ascending = false) =>
    marketing
      .from(name)
      .select("*")
      .eq("buyer_id", buyerId)
      .order(order, { ascending, nullsFirst: false })
      .then(({ data, error }) => {
        if (error) throw new Error(error.message);
        return (data ?? []) as T[];
      });

  const [evidence, threads, samples, quotations, orders] = await Promise.all([
    table<MarketingEvidence>("marketing_buyer_evidence", "message_date"),
    table<MarketingThread>("marketing_buyer_threads", "last_at"),
    table<MarketingSample>("marketing_buyer_samples", "requested_at"),
    table<MarketingQuotation>("marketing_buyer_quotations", "requested_at"),
    table<MarketingOrder>("marketing_buyer_orders", "ordered_at"),
  ]);

  return { evidence, threads, samples, quotations, orders };
}

/* The messages of one thread, oldest first, as the buyer and COTONEX
   actually wrote them.
 *
 * Fetched per thread rather than per buyer because a single buyer can carry
 * hundreds of threads and tens of thousands of words of quoted reply chain;
 * loading all of it to show one conversation would stall the page. The
 * (thread_id, sent_at) index on the base table makes each of these a cheap
 * lookup. */
export async function threadMessages(
  buyerId: string,
  threadId: string,
): Promise<MarketingMessage[]> {
  const { data, error } = await marketing
    .from("marketing_buyer_messages")
    .select(
      "id, thread_id, mailbox, from_email, from_name, to_emails, cc_emails, subject, sent_at, inbound, body",
    )
    .eq("buyer_id", buyerId)
    .eq("thread_id", threadId)
    .order("sent_at", { ascending: true });
  if (error) throw new Error(error.message);
  return (data ?? []) as MarketingMessage[];
}

export type BuyerTotals = {
  contacts: number;
  wrote: number;
  /** Wrote at least once AND the extraction judged them a genuine buyer. */
  buyers: number;
  named: number;
  companies: number;
  evidence: number;
  spend: number;
};

/* Counted with head requests, which return the number in a header and no
   rows at all: the tiles describe twelve thousand records and must not
   download them. */
/* PostgREST's filter builder is generic over the table, the select string
   and five more parameters, and supabase-js does not export a usable alias
   for "the same builder, narrowed". Spelling it out here once, with the
   escape hatch named, beats repeating it at every call site. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Refine = (query: any) => any;

const countOf = async (table: string, shape?: Refine) => {
  const base = marketing.from(table).select("id", { count: "exact", head: true });
  const { count, error } = await (shape ? shape(base) : base);
  if (error) throw new Error(error.message);
  return count ?? 0;
};

export async function buyerTotals(): Promise<BuyerTotals> {
  const [contacts, wrote, buyers, named, companies, evidence, spend] = await Promise.all([
    countOf("marketing_buyers"),
    countOf("marketing_buyers", (q) => q.gt("inbound_count", 0)),
    countOf("marketing_buyers", (q) => q.gt("inbound_count", 0).is("is_buyer", true)),
    countOf("marketing_buyers", (q) => q.not("full_name", "is", null)),
    countOf("marketing_companies"),
    countOf("marketing_buyer_evidence"),
    /* Read from the view, which sums in the database.
       Summing the rows here gave $1.04 against a real $8.16: PostgREST caps
       a plain select at a thousand rows and there are 16,526 calls, so the
       tile was quietly adding up the first thousand and stopping. A total
       that is wrong by eight times is worse than no total. */
    marketing
      .from("marketing_gemini_spend")
      .select("cost_usd")
      .then(({ data, error }) => {
        if (error) throw new Error(error.message);
        return (data ?? []).reduce(
          (sum, row: { cost_usd: number | string | null }) => sum + Number(row.cost_usd ?? 0),
          0,
        );
      }),
  ]);

  return { contacts, wrote, buyers, named, companies, evidence, spend };
}

/** The mailboxes that have been scanned, for the filter. */
export async function scannedMailboxes() {
  const { data, error } = await marketing
    .from("marketing_mailboxes")
    .select("email")
    .order("email");
  if (error) throw new Error(error.message);
  return (data ?? []).map((row: { email: string }) => row.email);
}

/** Countries present in the extracted companies, commonest first. */
export async function buyerCountries() {
  const { data, error } = await marketing
    .from("marketing_companies")
    .select("country")
    .not("country", "is", null)
    .limit(2000);
  if (error) throw new Error(error.message);

  const tally = new Map<string, number>();
  for (const row of (data ?? []) as { country: string }[]) {
    tally.set(row.country, (tally.get(row.country) ?? 0) + 1);
  }
  return [...tally.entries()]
    .map(([country, count]) => ({ country, count }))
    .sort((a, b) => b.count - a.count || a.country.localeCompare(b.country));
}

/* The earliest message with this buyer, either direction. It answers the
   client's first question about any relationship — who contacted whom
   first — from the mail itself rather than from the model's reading of it. */
export async function firstMessage(buyerId: string): Promise<MarketingMessage | null> {
  const { data, error } = await marketing
    .from("marketing_buyer_messages")
    .select("id, thread_id, mailbox, from_email, from_name, to_emails, cc_emails, subject, sent_at, inbound, body")
    .eq("buyer_id", buyerId)
    .order("sent_at", { ascending: true })
    .limit(1)
    .maybeSingle();
  if (error) throw new Error(error.message);
  return (data as MarketingMessage) ?? null;
}

/* Every §5 figure in one round trip, computed by the database. */
export async function dashboardCounts(): Promise<DashboardCounts> {
  const { data, error } = await marketing.rpc("marketing_dashboard_counts");
  if (error) throw new Error(error.message);
  return data as DashboardCounts;
}

/* §1: each mailbox's actual first and last email and when it last synced,
   read from the stored mail rather than from configuration. */
export async function mailboxCoverage(): Promise<MailboxCoverage[]> {
  const { data, error } = await marketing
    .from("marketing_mailbox_coverage")
    .select("*")
    .order("messages", { ascending: false });
  if (error) throw new Error(error.message);
  return (data ?? []) as MailboxCoverage[];
}

export async function merchandisers(): Promise<string[]> {
  const { data, error } = await marketing.rpc("marketing_merchandisers");
  if (error) throw new Error(error.message);
  return ((data ?? []) as (string | { marketing_merchandisers: string })[]).map((row) =>
    typeof row === "string" ? row : row.marketing_merchandisers,
  );
}

export async function setInactivityDays(days: number): Promise<void> {
  const { data: who } = await marketing.auth.getUser();
  const { error } = await marketing
    .from("marketing_settings")
    .update({ value: days, updated_at: new Date().toISOString(), updated_by: who.user?.email ?? null })
    .eq("key", "inactivity_days");
  if (error) throw new Error(error.message);
}

/* ------------------------------------------------------ corrections -- */

/* The fields staff may correct. Mirrors the allow-list in
   marketing_correct_buyer(), which is the one that is enforced. */
export type BuyerCorrection = Partial<{
  stage: BuyerStage | null;
  stage_reason: string | null;
  next_action: string | null;
  next_action_owner: "cotonex" | "buyer" | "nobody" | null;
  follow_up_at: string | null;
  merchandiser: string | null;
  full_name: string | null;
  designation: string | null;
  department: string | null;
  phone: string | null;
  whatsapp: string | null;
  opted_out: boolean;
  opt_out_evidence: string | null;
  is_buyer: boolean | null;
  not_buyer_reason: string | null;
}>;

export type BuyerChange = {
  id: string;
  field: string;
  old_value: unknown;
  new_value: unknown;
  note: string | null;
  changed_by: string | null;
  changed_at: string;
};

/* Every correction is written with the old value, the new one, who and
   when, by the database function — the browser cannot update the buyer
   table directly at all. */
export async function correctBuyer(buyerId: string, changes: BuyerCorrection, note?: string) {
  const { data, error } = await marketing.rpc("marketing_correct_buyer", {
    p_buyer: buyerId,
    p_changes: changes,
    p_note: note?.trim() || null,
  });
  if (error) throw new Error(error.message);
  return (data as { changed: number }).changed;
}

export async function buyerChanges(buyerId: string): Promise<BuyerChange[]> {
  const { data, error } = await marketing
    .from("marketing_buyer_changes")
    .select("id, field, old_value, new_value, note, changed_by, changed_at")
    .eq("buyer_id", buyerId)
    .order("changed_at", { ascending: false });
  if (error) throw new Error(error.message);
  return (data ?? []) as BuyerChange[];
}

/* ------------------------------------------------------- attachments -- */

export type DocumentType =
  | "quotation"
  | "proforma_invoice"
  | "purchase_order"
  | "order_confirmation"
  | "internal_order_sheet"
  | "price_list"
  | "specification"
  | "invoice"
  | "packing_list"
  | "artwork"
  | "other";

export type ExtractedDocument = {
  document_type?: DocumentType;
  issued_by?: "buyer" | "cotonex" | "other" | "unknown";
  reference?: string | null;
  document_date?: string | null;
  buyer_company?: string | null;
  currency?: string | null;
  items?: { product: string; specification?: string | null; quantity?: string | null; unit_price?: string | null; amount?: string | null }[];
  total?: string | null;
  moq?: string | null;
  delivery?: string | null;
  payment_terms?: string | null;
  summary?: string;
  quotes?: { field: string; quote: string }[];
  quotes_checked?: boolean;
  skipped?: string | null;
  error?: string | null;
};

export type BuyerAttachment = {
  id: string;
  message_id: string;
  thread_id: string;
  filename: string;
  mime_type: string | null;
  size: number | null;
  status: "listed" | "stored" | "skipped" | "too_large" | "failed";
  storage_path: string | null;
  extracted: ExtractedDocument | null;
  sent_at: string;
  inbound: boolean;
  mailbox: string;
  subject: string | null;
};

export const DOCUMENT_LABELS: Record<DocumentType, string> = {
  quotation: "Quotation",
  proforma_invoice: "Proforma invoice",
  purchase_order: "Purchase order",
  order_confirmation: "Order confirmation",
  internal_order_sheet: "Internal order sheet",
  price_list: "Price list",
  specification: "Specification",
  invoice: "Invoice",
  packing_list: "Packing list",
  artwork: "Artwork",
  other: "Document",
};

/* Every file in this buyer's conversations, signature images excluded.
   The view repeats a file once per buyer on its thread, so it is already
   one row per file here. */
export async function buyerAttachments(buyerId: string): Promise<BuyerAttachment[]> {
  const { data, error } = await marketing
    .from("marketing_buyer_attachments")
    .select("id, message_id, thread_id, filename, mime_type, size, status, storage_path, extracted, sent_at, inbound, mailbox, subject")
    .eq("buyer_id", buyerId)
    .eq("inline", false)
    .neq("status", "skipped")
    .order("sent_at", { ascending: false });
  if (error) throw new Error(error.message);
  return (data ?? []) as BuyerAttachment[];
}

/* A short-lived link to the original file. The storage policy allows it
   only for files inside a buyer's thread, checked by the database. */
export async function attachmentUrl(path: string, filename: string): Promise<string> {
  const { data, error } = await marketing.storage
    .from("marketing-attachments")
    .createSignedUrl(path, 120, { download: filename });
  if (error) throw new Error(error.message);
  return data.signedUrl;
}
