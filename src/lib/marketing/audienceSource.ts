import { marketing } from "./client";
import type { Company, Contact, ContactStatus } from "../domain/types";
import type { MergeIntelligence } from "../campaign/mergeFields";
import type { BuyerStage } from "../ingestion/trade";

/**
 * The extracted buyers, shaped as the broadcast builder already expects.
 *
 * Bulk email used to draw from the `contacts` table in the old project, so a
 * campaign went to the old list and never to the twelve thousand buyers the
 * extraction found. Rather than rewrite the audience rules -- which are
 * tested, and correct -- this maps the new tables onto the same Contact and
 * Company shapes and lets every existing filter, block and count work
 * unchanged.
 */

/* Which stages mean a person is mid-conversation.
 *
 * resolveAudience blocks these as `human_owned`, and that is the point: a
 * mass marketing email landing in the middle of a sample approval or a price
 * negotiation is worse than not sending at all, because a merchandiser is
 * already writing to that buyer by hand.
 *
 * Past buyers and dormant leads are deliberately NOT here. They are the
 * people a bulk send is for. */
const MID_CONVERSATION: BuyerStage[] = [
  "new_enquiry",
  "sample_requested",
  "sample_sent",
  "sample_feedback",
  "quotation",
  "order_received",
];

const STATUS: Record<BuyerStage, ContactStatus> = {
  new_enquiry: "enquiry_received",
  active: "conversation_started",
  awaiting_buyer_reply: "waiting_for_buyer",
  sample_requested: "active_lead",
  sample_sent: "active_lead",
  sample_feedback: "active_lead",
  quotation: "active_lead",
  order_received: "active_lead",
  repeat_buyer: "buyer_replied",
  past_buyer: "no_reply",
  dormant: "follow_up_required",
  not_interested: "no_reply",
  future_follow_up: "follow_up_required",
  trade_fair_lead: "never_contacted",
  potential_verify: "never_contacted",
};

type BuyerRow = {
  id: string;
  email: string;
  company_id: string | null;
  full_name: string | null;
  designation: string | null;
  department: string | null;
  phone: string | null;
  stage: BuyerStage | null;
  last_email_at: string | null;
  last_reply_at: string | null;
  opted_out: boolean | null;
  is_buyer: boolean | null;
  created_at: string | null;
};

/** A buyer row with its company embedded, as the merge-field query asks for it. */
type BuyerIntelRow = Record<string, string & string[] & number & boolean & null> & {
  email: string;
  marketing_companies: { website?: string; city?: string; address?: string; company_type?: string } | null;
};

type CompanyRow = {
  id: string;
  domain: string;
  name: string | null;
  website: string | null;
  country: string | null;
  country_code: string | null;
  city: string | null;
  company_type: string | null;
  created_at: string | null;
};

/* PostgREST caps a response at a thousand rows, and there are twelve
   thousand buyers, so the list is read a page at a time rather than
   silently truncated at the first thousand. */
/* PostgREST's filter builder is generic over the table, the select string
   and five more parameters, and supabase-js does not export a usable alias
   for "the same builder, narrowed". Spelling it out here once, with the
   escape hatch named, beats repeating it at every call site. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Refine = (query: any) => any;

const PAGE = 1000;

async function all<T>(table: string, select: string, shape?: Refine): Promise<T[]> {
  const rows: T[] = [];
  for (let from = 0; ; from += PAGE) {
    const base = marketing.from(table).select(select).range(from, from + PAGE - 1);
    const { data, error } = await (shape ? shape(base) : base);
    if (error) throw new Error(`${table}: ${error.message}`);
    const page = (data ?? []) as T[];
    rows.push(...page);
    if (page.length < PAGE) return rows;
  }
}

/** A company per domain, plus one synthesised for every buyer without one. */
export async function listMarketingCompanies(): Promise<Company[]> {
  const rows = await all<CompanyRow>("marketing_companies", "*");
  return rows.map((row) => ({
    id: row.id,
    name: row.name ?? row.domain,
    domain: row.domain,
    website: row.website ?? undefined,
    countryCode: row.country_code ?? "",
    country: row.country ?? "",
    city: row.city ?? undefined,
    industry: row.company_type ?? undefined,
    verified: true,
    sources: [],
    createdAt: row.created_at ?? new Date().toISOString(),
  }));
}

export type MarketingAudience = { contacts: Contact[]; companies: Company[] };

export async function loadMarketingAudience(): Promise<MarketingAudience> {
  const [buyers, companies] = await Promise.all([
    /* Only people who actually wrote. The rest of the table is everyone ever
       copied on a thread -- real addresses, but nothing was ever learnt about
       them, and a bulk send is not the place to find out. */
    all<BuyerRow>(
      "marketing_buyers",
      "id,email,company_id,full_name,designation,department,phone,stage,last_email_at,last_reply_at,opted_out,is_buyer,created_at",
      (q) => q.gt("inbound_count", 0),
    ),
    listMarketingCompanies(),
  ]);

  const byId = new Map(companies.map((company) => [company.id, company]));

  /* A buyer at gmail or a company the extraction could not name has no
     company row, and resolveAudience blocks a contact with no company
     outright. Abhinay at piscesglobal is exactly that case: forty-nine
     emails, a phone number, and a free-provider address. Rather than let him
     vanish from every send, each orphan gets a company standing for its own
     domain. */
  const synthetic = new Map<string, Company>();
  const companyFor = (buyer: BuyerRow): Company => {
    const known = buyer.company_id ? byId.get(buyer.company_id) : undefined;
    if (known) return known;

    const domain = buyer.email.split("@")[1] ?? "unknown";
    const made = synthetic.get(domain) ?? {
      id: `domain:${domain}`,
      name: domain,
      domain,
      countryCode: "",
      country: "",
      verified: true,
      sources: [],
      createdAt: new Date().toISOString(),
    };
    synthetic.set(domain, made);
    return made;
  };

  const contacts: Contact[] = buyers.map((buyer) => {
    const company = companyFor(buyer);
    const stage = buyer.stage;

    return {
      id: buyer.id,
      companyId: company.id,
      name: buyer.full_name ?? undefined,
      email: buyer.email,
      phone: buyer.phone ?? undefined,
      designation: buyer.designation ?? undefined,
      roleCategory: buyer.department ?? undefined,
      rolePriority: stage && MID_CONVERSATION.includes(stage) ? "high" : "medium",
      preferredLanguage: "en",
      status: stage ? STATUS[stage] : "never_contacted",
      lastTouchAt: buyer.last_email_at ?? undefined,
      lastReplyAt: buyer.last_reply_at ?? undefined,
      sequencePosition: {},
      /* `verified` is what keeps the hard gate's rejects out of a send while
         leaving them visible in the table. A contact the extraction judged
         not to be a buyer shows up greyed and labelled, never selected. */
      verified: buyer.is_buyer !== false,
      sources: [],
      /* The only absolute. Someone who asked us in writing to stop is never
         sent to, whatever the filters say. */
      doNotContact: buyer.opted_out === true,
      callConsent: false,
      createdAt: buyer.created_at ?? new Date().toISOString(),
    };
  });

  return { contacts, companies: [...companies, ...synthetic.values()] };
}

/* ------------------------------------------------------- merge fields -- */

/**
 * What the personalisation tokens read from, keyed by email.
 *
 * The same contract the old discovery scan filled, now filled from the
 * extraction: a merge field that finds nothing falls back, so a missing row
 * costs a generic greeting rather than a failed send.
 */
export async function loadMarketingIntelligence(
  emails: string[],
): Promise<Map<string, MergeIntelligence>> {
  const found = new Map<string, MergeIntelligence>();
  const wanted = [...new Set(emails.map((email) => email.toLowerCase().trim()).filter(Boolean))];
  if (wanted.length === 0) return found;

  const CHUNK = 200;
  for (let offset = 0; offset < wanted.length; offset += CHUNK) {
    const batch = wanted.slice(offset, offset + CHUNK);

    const { data, error } = await marketing
      .from("marketing_buyers")
      .select("*, marketing_companies(website, city, address, company_type)")
      .in("email", batch);

    /* A failure here must not stop a send, for the same reason it never did:
       the message still goes out with its fallbacks, which is exactly what
       happens for a contact the scan never saw. */
    if (error) {
      console.warn(`loadMarketingIntelligence: ${error.message}`);
      continue;
    }

    for (const row of (data ?? []) as unknown as BuyerIntelRow[]) {
      const company = row.marketing_companies ?? {};
      found.set(String(row.email).toLowerCase(), {
        stage: row.stage ?? undefined,
        stageTags: row.stage_tags ?? undefined,
        stageReason: row.stage_reason ?? undefined,
        firstContactAt: row.first_contact_at ?? undefined,
        lastMessageAt: row.last_email_at ?? undefined,
        lastReplyAt: row.last_reply_at ?? undefined,
        lastSubject: row.last_subject ?? undefined,
        threadCount: row.thread_count ?? undefined,
        summary: row.summary ?? undefined,
        website: company.website ?? undefined,
        city: company.city ?? undefined,
        address: company.address ?? undefined,
        whatsapp: row.whatsapp ?? undefined,
        companyType: company.company_type ?? undefined,
        otherEmails: row.other_emails ?? undefined,
        sharedAddress: row.shared_address ?? undefined,
        productInterests: row.product_categories ?? row.products ?? undefined,
        materials: row.materials ?? undefined,
        certifications: row.certifications ?? undefined,
        specifications: row.other_specs ?? undefined,
        nextAction: row.next_action
          ? {
              what: row.next_action,
              owner: row.next_action_owner ?? undefined,
              dueAt: row.follow_up_at ?? undefined,
            }
          : undefined,
        leadSource: row.source ?? undefined,
        mails: row.message_count ?? undefined,
        enquiries: row.inbound_count ?? undefined,
        optedOut: row.opted_out ?? undefined,
      });
    }
  }

  return found;
}
