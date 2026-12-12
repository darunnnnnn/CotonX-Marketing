/**
 * Reading a correspondence as a buying relationship.
 *
 * `classify.ts` decides *whether* a correspondent is a buyer. This decides
 * *where the relationship stands* and *what was actually discussed* — the
 * fifteen lifecycle stages, the samples, the quotations, the orders, the
 * products, and who owes the next reply.
 *
 * Three rules shape everything here, taken straight from the requirement:
 *
 *   1. **Direction is a fact, not a detail.** "Please send a sample" and "the
 *      sample has been sent" share a noun and mean opposite things. Every
 *      phrase list is tested against one side of the correspondence only.
 *
 *   2. **Never guess.** A field is filled from evidence or left undefined.
 *      The requirement says "use 'Not found' rather than guesswork", and an
 *      undefined here becomes "Not found" in the export — one decision, made
 *      at the edge, so nothing invents a value on the way.
 *
 *   3. **History is kept, not overwritten.** A buyer who sampled in 2023 and
 *      ordered in 2024 is a buyer with both facts. `stage` is where they are
 *      now; `tags` is everywhere they have been, and the two are computed
 *      separately so the first can never erase the second.
 *
 * Pure functions over plain data, like the rest of the ingestion pipeline:
 * no mailbox, no network, no clock except the one passed in.
 */

import {
  CERTIFICATIONS,
  COMPANY_TYPES,
  FORWARDED_ENQUIRY,
  FUTURE_FOLLOW_UP,
  MATERIALS,
  NEGOTIATION_TERMS,
  NOT_INTERESTED,
  ORDER_CONFIRMED,
  ORDER_TERMS,
  PRODUCT_CATEGORIES,
  QUOTATION_TERMS,
  REFERRAL,
  SAMPLE_FEEDBACK,
  SAMPLE_REQUEST,
  SAMPLE_SENT,
  SHARED_LOCAL_PARTS,
  TRADE_FAIR,
  UNSUBSCRIBE_REQUEST,
  firstMatch,
  matchesAny,
} from "./trade-lexicon.ts";

/* ------------------------------------------------------------- the input -- */

/**
 * One message, from the point of view of one correspondent.
 *
 * `inbound` is the whole reason this type exists separately from
 * `ParsedMessage`: the caller has already worked out which side wrote each
 * message, and every rule below depends on that answer rather than re-deriving
 * it from addresses it cannot see.
 */
export type TradeMessage = {
  id?: string;
  threadId?: string;
  subject: string;
  /** Plain text, quoted history already stripped. */
  body: string;
  /** ISO 8601. */
  date: string;
  /** True when the buyer wrote it; false when Cotonex did. */
  inbound: boolean;
  attachments?: string[];
};

export type TradeOptions = {
  /** The address this profile is about. Decides shared-vs-personal. */
  email: string;
  /** Now, injected so the stage rules are testable. */
  now?: Date;
};

/* ------------------------------------------------------------ the stages -- */

/** The fifteen categories of requirement §2, in the order they are listed. */
export type BuyerStage =
  | "new_enquiry"
  | "active"
  | "awaiting_buyer_reply"
  | "sample_requested"
  | "sample_sent"
  | "sample_feedback"
  | "quotation"
  | "order_received"
  | "repeat_buyer"
  | "past_buyer"
  | "dormant"
  | "not_interested"
  | "future_follow_up"
  | "trade_fair_lead"
  | "potential_verify";

export const STAGE_LABELS: Record<BuyerStage, string> = {
  new_enquiry: "New enquiry / Interested lead",
  active: "Active / Ongoing communication",
  awaiting_buyer_reply: "Follow-up pending / No buyer reply",
  sample_requested: "Sample requested / Sample in progress",
  sample_sent: "Sample sent / Feedback pending",
  sample_feedback: "Sample feedback / Rework / Rejected",
  quotation: "Quotation / Price / MOQ discussion",
  order_received: "Current order / PO received",
  repeat_buyer: "Repeat / Regular buyer",
  past_buyer: "Past buyer / Previous order",
  dormant: "Dormant / Inactive opportunity",
  not_interested: "Not interested / Lost / Cancelled",
  future_follow_up: "Future follow-up / Next season",
  trade_fair_lead: "Trade fair / Referral / Meeting lead",
  potential_verify: "Potential buyer — verify",
};

export const STAGE_ORDER: BuyerStage[] = Object.keys(STAGE_LABELS) as BuyerStage[];

/** Where a contact came from, when the mail says so. */
export type LeadSource =
  | "email"
  | "system_forwarded_enquiry"
  | "trade_fair"
  | "referral"
  | "outbound";

export const LEAD_SOURCE_LABELS: Record<LeadSource, string> = {
  email: "Email",
  system_forwarded_enquiry: "System-forwarded enquiry",
  trade_fair: "Trade fair / meeting",
  referral: "Referral",
  outbound: "Our outbound approach",
};

/* -------------------------------------------------------- activity rows -- */

/** A pointer back to the message a fact came from, so it can be checked. */
export type SourceRef = {
  subject: string;
  date: string;
  messageId?: string;
  threadId?: string;
  attachments?: string[];
};

export type SampleRecord = {
  requestedAt?: string;
  sentAt?: string;
  /** What the sample was, where the message names it. */
  product?: string;
  courier?: string;
  tracking?: string;
  /** Pending until the buyer says something; then approved, rework or rejected. */
  status: "requested" | "in_progress" | "sent" | "feedback_pending" | "approved" | "rework" | "rejected";
  feedback?: string;
  source: SourceRef;
};

export type QuotationRecord = {
  at: string;
  /** Who moved: the buyer asking, or us quoting. */
  direction: "requested" | "sent";
  product?: string;
  quantity?: string;
  moq?: string;
  price?: string;
  currency?: string;
  reference?: string;
  negotiated: boolean;
  source: SourceRef;
};

export type OrderRecord = {
  at: string;
  poNumber?: string;
  product?: string;
  quantity?: string;
  value?: string;
  currency?: string;
  /** A confirmed order, or an order under discussion. */
  confirmed: boolean;
  source: SourceRef;
};

/** One conversation, for the Communication History tab. */
export type ThreadRecord = {
  threadId?: string;
  subject: string;
  firstAt: string;
  lastAt: string;
  messages: number;
  inbound: number;
  outbound: number;
  /** What the thread was about, in the trade's own words. */
  topics: string[];
  outcome: string;
};

export type NextAction = {
  /** Who the ball is with. */
  owner: "cotonex" | "buyer" | "nobody";
  what: string;
  /** Only when the mail actually names a date. Never computed. */
  dueAt?: string;
};

/* --------------------------------------------------------- the profile -- */

export type TradeProfile = {
  stage: BuyerStage;
  /** Every stage ever evidenced, oldest first. History, not the current state. */
  tags: BuyerStage[];
  /** Why `stage` is what it is, in a sentence a person can argue with. */
  stageReason: string;

  firstContactAt?: string;
  lastMessageAt?: string;
  /** The last time *they* wrote. Different from lastMessageAt, and the one
      that says whether a follow-up is overdue. */
  lastReplyAt?: string;
  lastSubject?: string;
  threadCount: number;
  messageCount: number;
  inboundCount: number;

  summary: string;
  leadSource: LeadSource;
  leadSourceEvidence?: string;

  /** True when the address belongs to a company, not a named person. */
  sharedAddress: boolean;
  companyType?: string;
  companyTypeEvidence?: string;

  productInterests: string[];
  materials: string[];
  certifications: string[];
  /** GSM, sizes, colours and counts, as written. */
  specifications: string[];

  samples: SampleRecord[];
  quotations: QuotationRecord[];
  orders: OrderRecord[];
  threads: ThreadRecord[];
  nextAction: NextAction;

  /** Set when they asked to be left alone. Blocks every campaign. */
  optedOut: boolean;
  optOutEvidence?: SourceRef;

  /** A buyer enquiry that arrived through a form, with the real person's
      details recovered from the forwarded body. */
  forwarded?: ForwardedEnquiry;
};

/**
 * The buyer hiding inside an automated notification.
 *
 * Requirement §5 is emphatic that a genuine enquiry must not be thrown away
 * because a web form delivered it, and §1 that the original buyer's details
 * are what to capture, "not just the system sender". This is that recovery.
 */
export type ForwardedEnquiry = {
  name?: string;
  email?: string;
  phone?: string;
  company?: string;
  country?: string;
  message?: string;
};

/* ---------------------------------------------------------------- dates -- */

const DAY = 86_400_000;

const time = (iso: string) => {
  const value = Date.parse(iso);
  return Number.isFinite(value) ? value : 0;
};

const day = (iso?: string) => (iso ? iso.slice(0, 10) : undefined);

const daysBetween = (from: number, to: number) => Math.round((to - from) / DAY);

/* ------------------------------------------------------------ extractors -- */

/** Currency symbols and codes, for quotations and orders. */
const CURRENCY_RE = /(?:\b(USD|EUR|GBP|INR|AED|CHF|SEK|DKK|NOK|PLN|AUD|CAD)\b|([$€£₹]))/i;

/* A money amount with its currency. "USD 2.45", "€ 1,250.00", "2.45 USD". */
const PRICE_RE =
  /(?:\b(USD|EUR|GBP|INR|AED|CHF|SEK|DKK|NOK|PLN|AUD|CAD)\b|[$€£₹])\s*([\d][\d.,]*)|([\d][\d.,]*)\s*(?:\b(USD|EUR|GBP|INR|AED|CHF|SEK|DKK|NOK|PLN|AUD|CAD)\b|[$€£₹])/i;

/* A quantity with a unit the trade actually uses. */
const QUANTITY_RE =
  /\b([\d][\d.,]*)\s*(pcs|pieces|units|sets|kg|kgs|tons?|mt|metres|meters|mtrs?|yards?|yds?|containers?|cartons?|dozens?)\b/i;

/* A PO reference. Deliberately narrow: a loose pattern turns every number in
   the mail into a purchase order, and a wrong PO number is worse than none. */
const PO_RE =
  /\b(?:p\.?o\.?|purchase\s+order|order)\s*(?:number|no\.?|#|nr\.?|ref\.?)?\s*[:#-]?\s*([A-Z0-9][A-Z0-9/_-]{2,19})\b/i;

/* A quotation or proforma reference. */
const QUOTE_REF_RE =
  /\b(?:quotation|quote|proforma|pro\s*forma|pi|offer)\s*(?:number|no\.?|#|nr\.?|ref\.?)?\s*[:#-]?\s*([A-Z0-9][A-Z0-9/_-]{2,19})\b/i;

/* Fabric weight, thread count, sizes — written as the trade writes them. */
const SPEC_PATTERNS: { label: string; pattern: RegExp }[] = [
  { label: "GSM", pattern: /\b(\d{2,4})\s*(?:gsm|g\/m2|g\/m²|grams?\s*per\s*(?:square\s*)?met(?:er|re))\b/gi },
  { label: "Thread count", pattern: /\b(?:tc|thread\s*count)\s*[:-]?\s*(\d{2,4})\b|\b(\d{3,4})\s*tc\b/gi },
  { label: "Size", pattern: /\b(\d{2,3}\s*[x×]\s*\d{2,3}(?:\s*cm|\s*inch(?:es)?|")?)\b/gi },
  { label: "Yarn count", pattern: /\b(\d{1,2}s?\/\d{1,2})\s*(?:ne|count)?\b/gi },
];

const COURIERS = ["dhl", "fedex", "ups", "tnt", "aramex", "dpd", "gls", "blue dart", "bluedart", "ems"];

const TRACKING_RE = /\b(?:awb|tracking|consignment|docket)\s*(?:number|no\.?|#)?\s*[:#-]?\s*([A-Z0-9][A-Z0-9-]{6,21})\b/i;

/** Lower-cased subject + body, which is what every rule reads. */
const textOf = (message: TradeMessage) =>
  `${message.subject}\n${message.body}`.toLowerCase();

const refOf = (message: TradeMessage): SourceRef => ({
  subject: message.subject || "(no subject)",
  date: message.date,
  messageId: message.id,
  threadId: message.threadId,
  attachments: message.attachments?.length ? message.attachments : undefined,
});

/** Trim, collapse whitespace, and give back undefined rather than "". */
const clean = (value?: string): string | undefined => {
  const trimmed = value?.replace(/\s+/g, " ").trim();
  return trimmed && trimmed.length > 0 ? trimmed : undefined;
};

function currencyIn(text: string): string | undefined {
  const match = CURRENCY_RE.exec(text);
  if (!match) return undefined;
  const symbol = match[2];
  if (symbol) {
    return { "$": "USD", "€": "EUR", "£": "GBP", "₹": "INR" }[symbol];
  }
  return match[1]?.toUpperCase();
}

function priceIn(text: string): string | undefined {
  const match = PRICE_RE.exec(text);
  if (!match) return undefined;
  return clean(match[0]);
}

function quantityIn(text: string): string | undefined {
  const match = QUANTITY_RE.exec(text);
  return match ? clean(match[0]) : undefined;
}

function moqIn(text: string): string | undefined {
  /* Only a quantity that sits beside the word, so a general quantity in the
     same mail is not relabelled as a minimum. */
  const match = /\bmoq\b[^.\n]{0,40}?([\d][\d.,]*\s*(?:pcs|pieces|units|sets|kg|kgs|mt|tons?)?)/i.exec(text);
  return match ? clean(match[1]) : undefined;
}

function specificationsIn(text: string): string[] {
  const found = new Set<string>();
  for (const { label, pattern } of SPEC_PATTERNS) {
    /* A fresh regex per call: these carry /g and so carry lastIndex. */
    const regex = new RegExp(pattern.source, pattern.flags);
    let match: RegExpExecArray | null;
    while ((match = regex.exec(text)) !== null) {
      const value = clean(match[0]);
      if (value) found.add(`${label}: ${value}`);
      if (found.size > 24) break;
    }
  }
  return [...found];
}

/** The product category a particular message is about, if it names one. */
function productIn(text: string): string | undefined {
  for (const category of PRODUCT_CATEGORIES) {
    if (matchesAny(text, category.terms).length > 0) return category.label;
  }
  return undefined;
}

/* ------------------------------------------------- forwarded enquiries -- */

/* Web forms and B2B portals all write the same shape: a label, a colon, a
   value, one per line. Matching the labels rather than the senders means a
   portal nobody has seen before still yields its buyer. */
const FORM_FIELDS: { key: keyof ForwardedEnquiry; labels: string[] }[] = [
  { key: "name", labels: ["name", "full name", "contact name", "your name", "sender name", "from name", "customer name", "buyer name"] },
  { key: "email", labels: ["email", "e-mail", "email address", "e-mail address", "sender email", "contact email", "buyer email", "reply to", "reply-to"] },
  { key: "phone", labels: ["phone", "telephone", "mobile", "contact number", "phone number", "mobile number", "whatsapp"] },
  { key: "company", labels: ["company", "company name", "organisation", "organization", "firm", "business name"] },
  { key: "country", labels: ["country", "location", "region"] },
  { key: "message", labels: ["message", "enquiry", "inquiry", "requirement", "requirements", "comments", "query", "details", "subject of enquiry"] },
];

const EMAIL_RE = /[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}/i;

/**
 * Pulls the real buyer out of a notification that a form sent on their behalf.
 *
 * Returns undefined unless it finds a name or an address that is not the
 * notifier's own — a notification with nothing recoverable in it is just a
 * notification, and inventing a contact from one would be exactly the
 * guesswork the requirement forbids.
 */
export function parseForwardedEnquiry(
  body: string,
  notifierEmail?: string,
): ForwardedEnquiry | undefined {
  const found: ForwardedEnquiry = {};
  const lines = body.split(/\r?\n/).slice(0, 120);

  for (const raw of lines) {
    const line = raw.trim();
    if (!line || line.length > 300) continue;

    const split = /^\s*\**\s*([A-Za-z][A-Za-z /_-]{1,28})\s*\**\s*[:：]\s*(.+)$/.exec(line);
    if (!split) continue;

    const label = split[1].trim().toLowerCase().replace(/[_-]+/g, " ");
    const value = clean(split[2]);
    if (!value || value === "-" || /^n\/?a$/i.test(value)) continue;

    for (const field of FORM_FIELDS) {
      if (!field.labels.includes(label)) continue;
      if (found[field.key]) break;
      found[field.key] = value;
      break;
    }
  }

  /* A bare address anywhere in the body, when no labelled one was found. A
     forwarded enquiry usually carries the buyer's address even when the form
     did not label it. */
  if (!found.email) {
    const match = EMAIL_RE.exec(body);
    const candidate = match?.[0]?.toLowerCase();
    if (candidate && candidate !== notifierEmail?.toLowerCase()) found.email = candidate;
  }

  if (found.email && notifierEmail && found.email.toLowerCase() === notifierEmail.toLowerCase()) {
    found.email = undefined;
  }

  /* An address that only repeats the notifier, or a bare "message" with
     nobody attached, is not a recovered buyer. */
  if (!found.name && !found.email) return undefined;

  return found;
}

/* ------------------------------------------------------- the main pass -- */

/** Groups messages into conversations, falling back to the subject. */
function groupThreads(messages: TradeMessage[]): ThreadRecord[] {
  const groups = new Map<string, TradeMessage[]>();

  for (const message of messages) {
    /* Subject as the fallback key, stripped of reply and forward prefixes in
       the languages this mail arrives in, so "Re: Fwd: Towels" and "Towels"
       are one conversation rather than three. */
    const normalised = message.subject
      .toLowerCase()
      .replace(/^(?:\s*(?:re|aw|antw|rv|fw|fwd|wg|tr|rif|res)\s*(?:\[\d+\])?\s*:\s*)+/g, "")
      .replace(/\s+/g, " ")
      .trim();

    const key = message.threadId ?? (normalised || "(no subject)");
    const bucket = groups.get(key);
    if (bucket) bucket.push(message);
    else groups.set(key, [message]);
  }

  const records: ThreadRecord[] = [];

  for (const [key, group] of groups) {
    const sorted = [...group].sort((a, b) => time(a.date) - time(b.date));
    const text = sorted.map(textOf).join("\n");

    const topics = new Set<string>();
    const product = productIn(text);
    if (product) topics.add(product);
    if (firstMatch(text, QUOTATION_TERMS)) topics.add("Quotation / price");
    if (firstMatch(text, SAMPLE_REQUEST) || firstMatch(text, SAMPLE_SENT)) topics.add("Sample");
    if (firstMatch(text, ORDER_TERMS)) topics.add("Order");
    if (matchesAny(text, CERTIFICATIONS).length) topics.add("Certifications");
    if (firstMatch(text, TRADE_FAIR)) topics.add("Trade fair / meeting");

    const inbound = sorted.filter((message) => message.inbound).length;
    const last = sorted[sorted.length - 1];

    records.push({
      threadId: sorted[0].threadId ?? (key.startsWith("(") ? undefined : undefined),
      subject: sorted[0].subject || "(no subject)",
      firstAt: sorted[0].date,
      lastAt: last.date,
      messages: sorted.length,
      inbound,
      outbound: sorted.length - inbound,
      topics: [...topics],
      outcome: inbound === 0
        ? "We wrote; no reply on this thread"
        : last.inbound
          ? "Their message is the last one — a reply is owed"
          : "We replied last",
    });
  }

  return records.sort((a, b) => time(b.lastAt) - time(a.lastAt));
}

function collectSamples(messages: TradeMessage[]): SampleRecord[] {
  const records: SampleRecord[] = [];

  for (const message of messages) {
    const text = textOf(message);

    if (message.inbound) {
      const requested = firstMatch(text, SAMPLE_REQUEST);
      const feedback = firstMatch(text, SAMPLE_FEEDBACK);

      if (feedback) {
        /* Which way the feedback went. Rejection and rework are read
           explicitly; anything else positive is only called approved when the
           word is there. */
        const status = /\b(?:not approved|rejected|cannot use|unfortunately)\b/.test(text)
          ? "rejected"
          : /\b(?:rework|revise|revised|change|modify|amend)\b/.test(text)
            ? "rework"
            : /\b(?:approved|accept(?:ed)?|looks good|happy with)\b/.test(text)
              ? "approved"
              : "feedback_pending";

        records.push({
          status,
          feedback: clean(message.subject),
          product: productIn(text),
          source: refOf(message),
        });
        continue;
      }

      if (requested) {
        records.push({
          requestedAt: message.date,
          status: "requested",
          product: productIn(text),
          source: refOf(message),
        });
      }
      continue;
    }

    /* Outbound: did we actually send one? */
    if (firstMatch(text, SAMPLE_SENT)) {
      const courier = COURIERS.find((name) => text.includes(name));
      const tracking = TRACKING_RE.exec(`${message.subject} ${message.body}`)?.[1];

      records.push({
        sentAt: message.date,
        status: "sent",
        product: productIn(text),
        courier: courier ? courier.toUpperCase() : undefined,
        tracking: clean(tracking),
        source: refOf(message),
      });
    }
  }

  return records;
}

function collectQuotations(messages: TradeMessage[]): QuotationRecord[] {
  const records: QuotationRecord[] = [];

  for (const message of messages) {
    const text = textOf(message);

    /* Haggling counts as quotation activity in its own right. "Your price is
       high, give us a better price" names no quotation word at all, and
       dropping it would lose the negotiation the requirement asks to track
       and would leave the quotation it refers to looking unanswered. */
    const quoting = firstMatch(text, QUOTATION_TERMS);
    const haggling = firstMatch(text, NEGOTIATION_TERMS);
    if (!quoting && !haggling) continue;

    const raw = `${message.subject}\n${message.body}`;

    records.push({
      at: message.date,
      direction: message.inbound ? "requested" : "sent",
      product: productIn(text),
      quantity: quantityIn(raw),
      moq: moqIn(raw),
      price: priceIn(raw),
      currency: currencyIn(raw),
      reference: clean(QUOTE_REF_RE.exec(raw)?.[1]),
      negotiated: !!haggling,
      source: refOf(message),
    });
  }

  return records;
}

function collectOrders(messages: TradeMessage[]): OrderRecord[] {
  const records: OrderRecord[] = [];

  for (const message of messages) {
    const text = textOf(message);
    if (!firstMatch(text, ORDER_TERMS)) continue;

    const raw = `${message.subject}\n${message.body}`;

    records.push({
      at: message.date,
      poNumber: clean(PO_RE.exec(raw)?.[1]),
      product: productIn(text),
      quantity: quantityIn(raw),
      value: priceIn(raw),
      currency: currencyIn(raw),
      /* A confirmed order needs the language of confirmation, not just the
         word "order". The requirement asks for confirmed orders to be
         separable from enquiries and estimates, and this is that line. */
      confirmed: !!firstMatch(text, ORDER_CONFIRMED),
      source: refOf(message),
    });
  }

  return records;
}

function detectLeadSource(
  messages: TradeMessage[],
): { source: LeadSource; evidence?: string } {
  const firstInbound = messages.find((message) => message.inbound);
  const all = messages.map(textOf).join("\n");

  const fair = firstMatch(all, TRADE_FAIR);
  if (fair) return { source: "trade_fair", evidence: fair };

  const referral = firstMatch(all, REFERRAL);
  if (referral) return { source: "referral", evidence: referral };

  if (firstInbound) {
    const forwarded = firstMatch(textOf(firstInbound), FORWARDED_ENQUIRY);
    if (forwarded) return { source: "system_forwarded_enquiry", evidence: forwarded };
    return { source: "email" };
  }

  /* Nothing inbound at all: we found them, they did not find us. */
  return { source: "outbound" };
}

function detectCompanyType(text: string): { type?: string; evidence?: string } {
  for (const candidate of COMPANY_TYPES) {
    const hit = matchesAny(text, candidate.terms);
    if (hit.length > 0) return { type: candidate.type, evidence: hit[0] };
  }
  return {};
}

/** A company address rather than a person's. Requirement §5. */
export function isSharedAddress(email: string): boolean {
  const local = email.toLowerCase().split("@")[0] ?? "";
  const stripped = local.replace(/[._-]/g, "");
  return SHARED_LOCAL_PARTS.some((part) => stripped === part.replace(/[._-]/g, ""));
}

/* -------------------------------------------------------- stage finding -- */

/**
 * Which stages the correspondence has ever evidenced, in the order they
 * happened. This is the history the requirement insists on keeping.
 */
function evidencedStages(
  messages: TradeMessage[],
  samples: SampleRecord[],
  quotations: QuotationRecord[],
  orders: OrderRecord[],
  leadSource: LeadSource,
): BuyerStage[] {
  const stages: BuyerStage[] = [];
  const add = (stage: BuyerStage) => {
    if (!stages.includes(stage)) stages.push(stage);
  };

  const inbound = messages.filter((message) => message.inbound);

  if (inbound.length > 0) add("new_enquiry");
  if (leadSource === "trade_fair" || leadSource === "referral") add("trade_fair_lead");

  if (samples.some((sample) => sample.status === "requested")) add("sample_requested");
  if (samples.some((sample) => sample.status === "sent")) add("sample_sent");
  if (samples.some((sample) => ["approved", "rework", "rejected", "feedback_pending"].includes(sample.status))) {
    add("sample_feedback");
  }
  if (quotations.length > 0) add("quotation");

  const confirmed = orders.filter((order) => order.confirmed);
  if (confirmed.length > 0) add("order_received");
  /* Two confirmed orders on different days is a relationship, not an event. */
  const orderDays = new Set(confirmed.map((order) => day(order.at)));
  if (orderDays.size > 1) add("repeat_buyer");

  for (const message of inbound) {
    const text = textOf(message);
    if (firstMatch(text, NOT_INTERESTED)) add("not_interested");
    if (firstMatch(text, FUTURE_FOLLOW_UP)) add("future_follow_up");
  }

  return stages;
}

/**
 * Where the relationship stands now.
 *
 * Ordered by what overrides what, and every branch returns its own reason so
 * the screen can explain itself. The order is the requirement's own priority
 * read backwards: a declared exit beats an order, an order beats a sample, a
 * sample beats a quotation, and silence beats all of them once it has gone on
 * long enough — because a buyer who ordered in 2022 and has said nothing since
 * is a past buyer, not a current order.
 */
function currentStage(
  messages: TradeMessage[],
  samples: SampleRecord[],
  quotations: QuotationRecord[],
  orders: OrderRecord[],
  tags: BuyerStage[],
  now: number,
): { stage: BuyerStage; reason: string } {
  const sorted = [...messages].sort((a, b) => time(a.date) - time(b.date));
  const last = sorted[sorted.length - 1];
  const inbound = sorted.filter((message) => message.inbound);
  const lastInbound = inbound[inbound.length - 1];

  if (sorted.length === 0) {
    return { stage: "potential_verify", reason: "No messages to read." };
  }

  const sinceLast = daysBetween(time(last.date), now);
  const sinceReply = lastInbound ? daysBetween(time(lastInbound.date), now) : undefined;

  /* 1. They said no. Only ever from their own words, and only if they have
        not written something newer that moved on from it. */
  const refusal = [...inbound].reverse().find((message) => firstMatch(textOf(message), NOT_INTERESTED));
  if (refusal && refusal === lastInbound) {
    return {
      stage: "not_interested",
      reason: `Their last message declined: "${firstMatch(textOf(refusal), NOT_INTERESTED)}".`,
    };
  }

  /* 2. They asked us to come back later, and that is still the last word. */
  const later = [...inbound].reverse().find((message) => firstMatch(textOf(message), FUTURE_FOLLOW_UP));
  if (later && later === lastInbound && sinceLast > 30) {
    return {
      stage: "future_follow_up",
      reason: `They asked us to reconnect later ("${firstMatch(textOf(later), FUTURE_FOLLOW_UP)}").`,
    };
  }

  /* 3. Orders. Recent means live; old and quiet means past. */
  const confirmed = orders.filter((order) => order.confirmed).sort((a, b) => time(a.at) - time(b.at));
  const lastOrder = confirmed[confirmed.length - 1];

  if (lastOrder) {
    const sinceOrder = daysBetween(time(lastOrder.at), now);
    const repeat = new Set(confirmed.map((order) => day(order.at))).size > 1;

    if (sinceOrder <= 180) {
      return repeat
        ? { stage: "repeat_buyer", reason: `${confirmed.length} confirmed orders, the last ${sinceOrder} days ago.` }
        : { stage: "order_received", reason: `A confirmed order ${sinceOrder} days ago${lastOrder.poNumber ? ` (PO ${lastOrder.poNumber})` : ""}.` };
    }
    if (sinceLast > 365) {
      return {
        stage: "past_buyer",
        reason: `Ordered ${Math.round(sinceOrder / 365)} year(s) ago and nothing since.`,
      };
    }
    return repeat
      ? { stage: "repeat_buyer", reason: `${confirmed.length} confirmed orders; still in contact.` }
      : { stage: "past_buyer", reason: `One confirmed order ${sinceOrder} days ago; still in contact.` };
  }

  /* 4. Dormant beats the middle stages: an old sample thread is not a live
        sample. Two years of silence from a correspondent who never ordered. */
  if (sinceLast > 365) {
    return {
      stage: "dormant",
      reason: `Nothing either way for ${Math.round(sinceLast / 30)} months.`,
    };
  }

  /* 5. Sample stages, newest fact wins. */
  const feedback = samples.find((sample) =>
    ["approved", "rework", "rejected"].includes(sample.status),
  );
  if (feedback && tags.includes("sample_feedback")) {
    return { stage: "sample_feedback", reason: `Buyer responded to the sample: ${feedback.status}.` };
  }

  const sent = samples.filter((sample) => sample.sentAt).sort((a, b) => time(a.sentAt!) - time(b.sentAt!));
  const requested = samples.filter((sample) => sample.requestedAt).sort((a, b) => time(a.requestedAt!) - time(b.requestedAt!));

  const lastSent = sent[sent.length - 1];
  const lastRequested = requested[requested.length - 1];

  if (lastSent && (!lastRequested || time(lastSent.sentAt!) >= time(lastRequested.requestedAt!))) {
    return { stage: "sample_sent", reason: "A sample went out and no feedback has come back yet." };
  }
  if (lastRequested) {
    return { stage: "sample_requested", reason: "They asked for a sample; nothing recorded as sent." };
  }

  /* 6. Quotation talk. */
  if (quotations.length > 0) {
    const negotiating = quotations.some((quotation) => quotation.negotiated);
    return {
      stage: "quotation",
      reason: negotiating
        ? "Prices have been quoted and are being negotiated."
        : `${quotations.length} quotation message(s) in the thread.`,
    };
  }

  /* 7. Who owes the reply. */
  if (!last.inbound && inbound.length > 0) {
    return {
      stage: "awaiting_buyer_reply",
      reason: `We wrote last, ${sinceLast} days ago; no reply since.`,
    };
  }
  if (!last.inbound && inbound.length === 0) {
    return {
      stage: "awaiting_buyer_reply",
      reason: "We have written to them and they have never replied.",
    };
  }

  /* 8. Live conversation, or a single first enquiry. */
  if (sinceReply !== undefined && sinceReply <= 90) {
    return inbound.length === 1
      ? { stage: "new_enquiry", reason: "One enquiry from them, recent, nothing further yet." }
      : { stage: "active", reason: `${inbound.length} messages from them, the last ${sinceReply} days ago.` };
  }

  return { stage: "potential_verify", reason: "Correspondence exists but says nothing that settles a stage." };
}

function describeNextAction(
  messages: TradeMessage[],
  stage: BuyerStage,
  now: number,
): NextAction {
  const sorted = [...messages].sort((a, b) => time(a.date) - time(b.date));
  const last = sorted[sorted.length - 1];
  if (!last) return { owner: "nobody", what: "Nothing recorded." };

  const sinceLast = daysBetween(time(last.date), now);

  /* A date the buyer actually named. Only recorded when written down, as the
     requirement asks — never a reminder this code invented. */
  const promised = /\b(?:in|after|by|from)\s+(january|february|march|april|may|june|july|august|september|october|november|december|q[1-4]|next\s+(?:week|month|season|year))\b/i
    .exec(`${last.subject} ${last.body}`)?.[0];

  if (stage === "not_interested") {
    return { owner: "nobody", what: "They declined. Keep for future marketing only." };
  }
  if (stage === "future_follow_up") {
    return { owner: "cotonex", what: `Reconnect when they asked${promised ? ` — they said "${promised}"` : ""}.`, dueAt: undefined };
  }
  if (stage === "sample_sent") {
    return { owner: "buyer", what: "Sample feedback is pending with the buyer." };
  }
  if (stage === "sample_requested") {
    return { owner: "cotonex", what: "A sample was asked for and has not been recorded as sent." };
  }
  if (stage === "sample_feedback") {
    return { owner: "cotonex", what: "Act on the buyer's sample comments." };
  }
  if (stage === "awaiting_buyer_reply") {
    return { owner: "buyer", what: `We wrote ${sinceLast} days ago and are waiting.` };
  }
  if (stage === "dormant" || stage === "past_buyer") {
    return { owner: "cotonex", what: "Dormant. A re-approach is the only open move." };
  }
  if (last.inbound) {
    return { owner: "cotonex", what: `They wrote last, ${sinceLast} days ago — a reply is owed.` };
  }
  return { owner: "buyer", what: "Waiting on the buyer." };
}

function writeSummary(profile: Omit<TradeProfile, "summary">, email: string): string {
  const parts: string[] = [];

  parts.push(STAGE_LABELS[profile.stage]);

  if (profile.messageCount > 0) {
    parts.push(
      `${profile.messageCount} message${profile.messageCount === 1 ? "" : "s"} across ` +
        `${profile.threadCount} thread${profile.threadCount === 1 ? "" : "s"}` +
        (profile.inboundCount === 0 ? ", none from them" : `, ${profile.inboundCount} from them`),
    );
  }

  if (profile.productInterests.length > 0) {
    parts.push(`interested in ${profile.productInterests.slice(0, 3).join(", ")}`);
  }
  if (profile.orders.length > 0) {
    const confirmed = profile.orders.filter((order) => order.confirmed).length;
    if (confirmed > 0) parts.push(`${confirmed} confirmed order${confirmed === 1 ? "" : "s"}`);
  }
  if (profile.samples.length > 0) parts.push(`${profile.samples.length} sample event(s)`);
  if (profile.quotations.length > 0) parts.push(`${profile.quotations.length} quotation message(s)`);
  if (profile.optedOut) parts.push("ASKED NOT TO BE CONTACTED");
  if (profile.sharedAddress) parts.push(`${email} is a shared company address`);

  return `${parts.join(". ")}.`;
}

/* --------------------------------------------------------------- entry -- */

/**
 * Everything requirement §2, §3 and §4 ask for about one correspondent,
 * derived from their mail and nothing else.
 */
export function analyseTrade(messages: TradeMessage[], options: TradeOptions): TradeProfile {
  const now = (options.now ?? new Date()).getTime();
  const sorted = [...messages].sort((a, b) => time(a.date) - time(b.date));
  const inbound = sorted.filter((message) => message.inbound);
  const allText = sorted.map(textOf).join("\n");
  const theirText = inbound.map(textOf).join("\n");

  const samples = collectSamples(sorted);
  const quotations = collectQuotations(sorted);
  const orders = collectOrders(sorted);
  const threads = groupThreads(sorted);
  const lead = detectLeadSource(sorted);

  const tags = evidencedStages(sorted, samples, quotations, orders, lead.source);
  const { stage, reason } = currentStage(sorted, samples, quotations, orders, tags, now);

  /* An opt-out is read from their words only. Ours quote theirs, and the
     footer of our own campaign mail contains the word by law. */
  const optOutMessage = inbound.find((message) => firstMatch(textOf(message), UNSUBSCRIBE_REQUEST));

  const company = detectCompanyType(theirText);

  /* Product interest from the whole correspondence, theirs and ours: what we
     quoted them is as much a statement of their interest as what they asked
     for, and for the many who never replied it is the only statement there is. */
  const productInterests = PRODUCT_CATEGORIES.filter(
    (category) => matchesAny(allText, category.terms).length > 0,
  ).map((category) => category.label);

  const lastInbound = inbound[inbound.length - 1];
  const last = sorted[sorted.length - 1];

  const base: Omit<TradeProfile, "summary"> = {
    stage,
    tags,
    stageReason: reason,

    firstContactAt: sorted[0]?.date,
    lastMessageAt: last?.date,
    lastReplyAt: lastInbound?.date,
    lastSubject: clean(last?.subject),
    threadCount: threads.length,
    messageCount: sorted.length,
    inboundCount: inbound.length,

    leadSource: lead.source,
    leadSourceEvidence: lead.evidence,

    sharedAddress: isSharedAddress(options.email),
    companyType: company.type,
    companyTypeEvidence: company.evidence,

    productInterests,
    materials: matchesAny(allText, MATERIALS),
    certifications: matchesAny(allText, CERTIFICATIONS),
    specifications: specificationsIn(allText),

    samples,
    quotations,
    orders,
    threads,
    nextAction: describeNextAction(sorted, stage, now),

    optedOut: !!optOutMessage,
    optOutEvidence: optOutMessage ? refOf(optOutMessage) : undefined,

    forwarded: lead.source === "system_forwarded_enquiry" && inbound[0]
      ? parseForwardedEnquiry(inbound[0].body, options.email)
      : undefined,
  };

  return { ...base, summary: writeSummary(base, options.email) };
}
