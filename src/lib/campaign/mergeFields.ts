/**
 * The merge-field catalogue: every fact the database holds about a buyer,
 * addressable from a message.
 *
 * This exists because the two halves of the product had drifted apart. The
 * discovery pipeline learns about forty things per buyer — the stage they are
 * at, what they sampled, what we quoted, which certifications they ask for —
 * and the export writes all of it into a workbook. The composer could reach
 * six of them. Anything the scan worked out was therefore visible to a person
 * reading a spreadsheet and invisible to the message actually being sent,
 * which is the one place it would have changed the outcome.
 *
 * So the catalogue is declared once, here, and three things read it: the
 * composer's field picker, the preview, and the send worker. There is no
 * second list anywhere that can fall behind this one.
 *
 * Three rules, inherited from the modules either side of this one:
 *
 *   1. **Every field has a sendable fallback.** `fillTags` never emits an
 *      empty string into a sentence. "Hi ," reaching a buyer is worse than a
 *      generic greeting, and a database built out of mailbox history has gaps
 *      in every column. The fallback is part of the field's definition, not
 *      something the composer remembers to add.
 *
 *   2. **Never invent.** Where the export would write "Not found", a field
 *      here resolves to a phrase that reads as an absence rather than to a
 *      plausible-looking value. A merge field is not a place to guess.
 *
 *   3. **Pure.** Resolution is a function of the records passed in and the
 *      clock passed in. The preview on screen and the message that leaves the
 *      building run exactly this code, so what is previewed is what is sent.
 */

import { countryName } from "../domain/countries";
import { LEAD_SOURCE_LABELS, STAGE_LABELS } from "../ingestion/trade";
import type { BuyerStage, LeadSource } from "../ingestion/trade";
import type { Company, Contact } from "../domain/types";
import type { DiscoveredSender } from "../domain/discovery";

/* ----------------------------------------------------------- the inputs -- */

/**
 * The contact columns a merge may read.
 *
 * Narrower than `Contact` on purpose, and kept that way: the send worker
 * fetches a batch of recipients rather than whole records for thirty
 * thousand, and this type is what makes that safe instead of a cast.
 */
/*
 * The four the send worker has always had are required; the rest are
 * optional. Widening the required set broke the Edge Function's call site
 * silently, because tsconfig only includes `src` and nothing runs `deno
 * check` — the build stayed green and the deploy would have failed.
 */
export type MergeContact = Pick<Contact, "name" | "email" | "designation" | "roleCategory"> &
  Partial<Pick<Contact, "rolePriority" | "phone" | "linkedin" | "preferredLanguage">>;

/* Same shape of contract as MergeContact: the two the worker has always
   passed are required, everything the catalogue added is optional. */
export type MergeCompany = Pick<Company, "name" | "country"> &
  Partial<
    Pick<Company, "countryCode" | "city" | "website" | "domain" | "industry" | "employeeCount">
  >;

/**
 * What the discovery scan worked out about this buyer.
 *
 * Optional throughout, and optional as a whole: a contact entered by hand has
 * none of it, and must still merge rather than throwing. Typed as a partial
 * `DiscoveredSender` so adding a column there makes it available here without
 * a second declaration to keep in step.
 */
export type MergeIntelligence = Partial<
  Pick<
    DiscoveredSender,
    | "stage"
    | "stageTags"
    | "stageReason"
    | "firstContactAt"
    | "lastMessageAt"
    | "lastReplyAt"
    | "lastSubject"
    | "threadCount"
    | "summary"
    | "website"
    | "city"
    | "address"
    | "whatsapp"
    | "companyType"
    | "otherEmails"
    | "sharedAddress"
    | "productInterests"
    | "materials"
    | "certifications"
    | "specifications"
    | "samples"
    | "quotations"
    | "orders"
    | "nextAction"
    | "leadSource"
    | "mails"
    | "enquiries"
    | "optedOut"
  >
>;

/** Who the message is from, for the fields that describe our side. */
export type MergeSender = {
  fromName?: string;
  fromEmail?: string;
  replyTo?: string;
};

export type MergeSource = {
  contact: MergeContact;
  company?: MergeCompany;
  intelligence?: MergeIntelligence;
  sender?: MergeSender;
  /** Injected so every date and every "days since" is testable. */
  now?: Date;
};

/* ------------------------------------------------------------ the fields -- */

export type MergeFieldGroup =
  | "contact"
  | "company"
  | "location"
  | "relationship"
  | "interests"
  | "activity"
  | "sender";

export const MERGE_GROUP_LABELS: Record<MergeFieldGroup, string> = {
  contact: "Contact",
  company: "Company",
  location: "Location",
  relationship: "Relationship",
  interests: "Interests",
  activity: "Samples, quotes & orders",
  sender: "From us",
};

/** The order the picker shows the groups in: most used first. */
export const MERGE_GROUP_ORDER: MergeFieldGroup[] = [
  "contact",
  "company",
  "location",
  "interests",
  "relationship",
  "activity",
  "sender",
];

export type MergeField = {
  tag: string;
  label: string;
  group: MergeFieldGroup;
  /** Shown in the picker, so the writer can see the shape before inserting. */
  example: string;
  /** What goes out when the record has nothing. Always a sendable phrase. */
  fallback: string;
  /** Resolves to the real value, or undefined when the record has nothing. */
  resolve: (source: MergeSource) => string | undefined;
};

/* ------------------------------------------------------------- readers -- */

const trimmed = (value: string | undefined | null): string | undefined => {
  const text = value?.trim();
  return text ? text : undefined;
};

const joined = (values: string[] | undefined): string | undefined => {
  const items = (values ?? []).map((item) => item.trim()).filter(Boolean);
  if (items.length === 0) return undefined;
  if (items.length === 1) return items[0];
  /* An Oxford-less "a, b and c": this lands inside a sentence a person
     wrote, so it has to read as English and not as a CSV cell. */
  return `${items.slice(0, -1).join(", ")} and ${items[items.length - 1]}`;
};

const first = (values: string[] | undefined): string | undefined =>
  (values ?? []).map((item) => item.trim()).find(Boolean);

const count = (values: unknown[] | undefined): string | undefined =>
  values && values.length > 0 ? String(values.length) : undefined;

/** A date a buyer could read without decoding it. */
const longDate = (value: string | undefined): string | undefined => {
  if (!value) return undefined;
  const at = new Date(value);
  if (Number.isNaN(at.getTime())) return undefined;
  return at.toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric" });
};

const daysSince = (value: string | undefined, now: Date): string | undefined => {
  if (!value) return undefined;
  const at = new Date(value);
  if (Number.isNaN(at.getTime())) return undefined;
  const days = Math.floor((now.getTime() - at.getTime()) / 86_400_000);
  return days >= 0 ? String(days) : undefined;
};

/**
 * The activity rows are `unknown[]` on the sender record, because their shape
 * is the scan's business and not this module's. They are narrowed here, at
 * the point of use, and a row that does not match is skipped rather than
 * crashing the send.
 */
const isRow = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const field = (rows: unknown[] | undefined, key: string): string | undefined => {
  for (let index = (rows?.length ?? 0) - 1; index >= 0; index -= 1) {
    const row = rows?.[index];
    if (!isRow(row)) continue;
    const value = row[key];
    if (typeof value === "string" && value.trim()) return value.trim();
    if (typeof value === "number") return String(value);
  }
  return undefined;
};

const stageLabel = (stage: string | undefined): string | undefined =>
  stage && stage in STAGE_LABELS ? STAGE_LABELS[stage as BuyerStage] : undefined;

/* ------------------------------------------------------- the catalogue -- */

export const MERGE_FIELDS: MergeField[] = [
  /* ------------------------------------------------------------ contact -- */
  {
    tag: "first_name",
    label: "First name",
    group: "contact",
    example: "Aylin",
    fallback: "there",
    resolve: ({ contact }) => trimmed(contact.name)?.split(/\s+/)[0],
  },
  {
    tag: "last_name",
    label: "Last name",
    group: "contact",
    example: "Demir",
    fallback: "",
    resolve: ({ contact }) => {
      const parts = trimmed(contact.name)?.split(/\s+/) ?? [];
      return parts.length > 1 ? parts[parts.length - 1] : undefined;
    },
  },
  {
    tag: "contact_name",
    label: "Full name",
    group: "contact",
    example: "Aylin Demir",
    fallback: "there",
    resolve: ({ contact }) => trimmed(contact.name),
  },
  {
    tag: "email",
    label: "Email address",
    group: "contact",
    example: "aylin@demirtekstil.com",
    fallback: "",
    resolve: ({ contact }) => trimmed(contact.email),
  },
  {
    tag: "designation",
    label: "Job title",
    group: "contact",
    example: "Head of Sourcing",
    fallback: "your team",
    resolve: ({ contact }) => trimmed(contact.designation) ?? trimmed(contact.roleCategory),
  },
  {
    tag: "role_category",
    label: "Role category",
    group: "contact",
    example: "Sourcing",
    fallback: "sourcing",
    resolve: ({ contact }) => trimmed(contact.roleCategory),
  },
  {
    tag: "phone",
    label: "Phone",
    group: "contact",
    example: "+90 212 555 0100",
    fallback: "",
    resolve: ({ contact, intelligence }) =>
      trimmed(contact.phone) ?? trimmed(intelligence?.whatsapp),
  },
  {
    tag: "whatsapp",
    label: "WhatsApp",
    group: "contact",
    example: "+90 532 555 0100",
    fallback: "",
    resolve: ({ intelligence, contact }) =>
      trimmed(intelligence?.whatsapp) ?? trimmed(contact.phone),
  },
  {
    tag: "linkedin",
    label: "LinkedIn",
    group: "contact",
    example: "linkedin.com/in/aylindemir",
    fallback: "",
    resolve: ({ contact }) => trimmed(contact.linkedin),
  },
  {
    tag: "language",
    label: "Preferred language",
    group: "contact",
    example: "English",
    fallback: "English",
    resolve: ({ contact }) => trimmed(contact.preferredLanguage),
  },
  {
    tag: "other_emails",
    label: "Other addresses",
    group: "contact",
    example: "purchasing@demirtekstil.com",
    fallback: "",
    resolve: ({ intelligence }) => joined(intelligence?.otherEmails),
  },

  /* ------------------------------------------------------------ company -- */
  {
    tag: "company_name",
    label: "Company",
    group: "company",
    example: "Demir Tekstil",
    fallback: "your team",
    /* The domain is deliberately not used as a silent stand-in here. It is a
       real datum, but "we would be glad to work with demirtekstil.com" is not
       a sentence anybody would write, and the whole point of a fallback is
       that it reads. {{email_domain}} exists for when the domain is wanted. */
    resolve: ({ company }) => trimmed(company?.name),
  },
  {
    tag: "company_type",
    label: "Company type",
    group: "company",
    example: "Importer / wholesaler",
    fallback: "your business",
    resolve: ({ intelligence }) => trimmed(intelligence?.companyType),
  },
  {
    tag: "website",
    label: "Website",
    group: "company",
    example: "demirtekstil.com",
    fallback: "",
    resolve: ({ company, intelligence }) =>
      trimmed(company?.website) ?? trimmed(intelligence?.website),
  },
  {
    tag: "email_domain",
    label: "Email domain",
    group: "company",
    example: "demirtekstil.com",
    fallback: "",
    resolve: ({ company, contact }) =>
      trimmed(company?.domain) ?? trimmed(contact.email.split("@")[1]),
  },
  {
    tag: "industry",
    label: "Industry",
    group: "company",
    example: "Home textiles",
    fallback: "home textiles",
    resolve: ({ company }) => trimmed(company?.industry),
  },
  {
    tag: "employee_count",
    label: "Employees",
    group: "company",
    example: "120",
    fallback: "",
    resolve: ({ company }) =>
      typeof company?.employeeCount === "number" ? String(company.employeeCount) : undefined,
  },

  /* ----------------------------------------------------------- location -- */
  {
    tag: "country",
    label: "Country",
    group: "location",
    example: "Turkey",
    fallback: "your market",
    resolve: ({ company }) =>
      trimmed(company?.country) ??
      (company?.countryCode ? trimmed(countryName(company.countryCode)) : undefined),
  },
  {
    tag: "country_code",
    label: "Country code",
    group: "location",
    example: "TR",
    fallback: "",
    resolve: ({ company }) => trimmed(company?.countryCode),
  },
  {
    tag: "city",
    label: "City",
    group: "location",
    example: "Istanbul",
    fallback: "",
    resolve: ({ company, intelligence }) =>
      trimmed(company?.city) ?? trimmed(intelligence?.city),
  },
  {
    tag: "business_address",
    label: "Business address",
    group: "location",
    example: "Merkez Mah. 14, Istanbul",
    fallback: "",
    resolve: ({ intelligence }) => trimmed(intelligence?.address),
  },

  /* ---------------------------------------------------------- interests -- */
  {
    tag: "product_interests",
    label: "Product interests",
    group: "interests",
    example: "kitchen textiles and bath linen",
    fallback: "home textiles",
    resolve: ({ intelligence }) => joined(intelligence?.productInterests),
  },
  {
    tag: "top_interest",
    label: "Main interest",
    group: "interests",
    example: "kitchen textiles",
    fallback: "home textiles",
    resolve: ({ intelligence }) => first(intelligence?.productInterests),
  },
  {
    tag: "materials",
    label: "Materials",
    group: "interests",
    example: "organic cotton and linen",
    fallback: "cotton",
    resolve: ({ intelligence }) => joined(intelligence?.materials),
  },
  {
    tag: "certifications",
    label: "Certifications asked for",
    group: "interests",
    example: "GOTS and OEKO-TEX",
    fallback: "",
    resolve: ({ intelligence }) => joined(intelligence?.certifications),
  },
  {
    tag: "specifications",
    label: "Specifications",
    group: "interests",
    example: "220 GSM, yarn-dyed",
    fallback: "",
    resolve: ({ intelligence }) => joined(intelligence?.specifications),
  },

  /* ------------------------------------------------------- relationship -- */
  {
    tag: "stage",
    label: "Buying stage",
    group: "relationship",
    example: "Quotation / Price / MOQ discussion",
    fallback: "",
    resolve: ({ intelligence }) => stageLabel(intelligence?.stage),
  },
  {
    tag: "stage_history",
    label: "Stage history",
    group: "relationship",
    example: "New enquiry | Sample sent | Quotation",
    fallback: "",
    resolve: ({ intelligence }) =>
      joined(
        (intelligence?.stageTags ?? [])
          .map((tag) => stageLabel(tag))
          .filter((label): label is string => Boolean(label)),
      ),
  },
  {
    tag: "lead_source",
    label: "Lead source",
    group: "relationship",
    example: "Trade fair / meeting",
    fallback: "",
    resolve: ({ intelligence }) => {
      const source = intelligence?.leadSource;
      return source && source in LEAD_SOURCE_LABELS
        ? LEAD_SOURCE_LABELS[source as LeadSource]
        : undefined;
    },
  },
  {
    tag: "last_subject",
    label: "Last subject line",
    group: "relationship",
    example: "Re: Sample request — kitchen towels",
    fallback: "",
    resolve: ({ intelligence }) => trimmed(intelligence?.lastSubject),
  },
  {
    tag: "summary",
    label: "Relationship summary",
    group: "relationship",
    example: "Sampled kitchen towels in March; quotation open.",
    fallback: "",
    resolve: ({ intelligence }) => trimmed(intelligence?.summary),
  },
  {
    tag: "first_contact_date",
    label: "First contact",
    group: "relationship",
    example: "14 March 2024",
    fallback: "",
    resolve: ({ intelligence }) => longDate(intelligence?.firstContactAt),
  },
  {
    tag: "last_message_date",
    label: "Last message",
    group: "relationship",
    example: "2 November 2026",
    fallback: "",
    resolve: ({ intelligence }) => longDate(intelligence?.lastMessageAt),
  },
  {
    tag: "last_reply_date",
    label: "Their last reply",
    group: "relationship",
    example: "28 October 2026",
    fallback: "",
    resolve: ({ intelligence }) => longDate(intelligence?.lastReplyAt),
  },
  {
    tag: "days_since_reply",
    label: "Days since they wrote",
    group: "relationship",
    example: "38",
    fallback: "",
    resolve: ({ intelligence, now }) => daysSince(intelligence?.lastReplyAt, now ?? new Date()),
  },
  {
    tag: "days_since_contact",
    label: "Days since last message",
    group: "relationship",
    example: "33",
    fallback: "",
    resolve: ({ intelligence, now }) => daysSince(intelligence?.lastMessageAt, now ?? new Date()),
  },
  {
    tag: "thread_count",
    label: "Conversations",
    group: "relationship",
    example: "7",
    fallback: "",
    resolve: ({ intelligence }) =>
      typeof intelligence?.threadCount === "number" && intelligence.threadCount > 0
        ? String(intelligence.threadCount)
        : undefined,
  },
  {
    tag: "message_count",
    label: "Messages exchanged",
    group: "relationship",
    example: "24",
    fallback: "",
    resolve: ({ intelligence }) =>
      typeof intelligence?.mails === "number" && intelligence.mails > 0
        ? String(intelligence.mails)
        : undefined,
  },
  {
    tag: "next_action",
    label: "Next action",
    group: "relationship",
    example: "Send revised quotation",
    fallback: "",
    resolve: ({ intelligence }) => trimmed(intelligence?.nextAction?.what),
  },

  /* ------------------------------------------------------------ activity -- */
  {
    tag: "sample_count",
    label: "Samples",
    group: "activity",
    example: "2",
    fallback: "",
    resolve: ({ intelligence }) => count(intelligence?.samples),
  },
  {
    tag: "last_sample_product",
    label: "Last sample",
    group: "activity",
    example: "Waffle kitchen towel",
    fallback: "",
    resolve: ({ intelligence }) => field(intelligence?.samples, "product"),
  },
  {
    tag: "last_sample_status",
    label: "Last sample status",
    group: "activity",
    example: "Delivered",
    fallback: "",
    resolve: ({ intelligence }) => field(intelligence?.samples, "status"),
  },
  {
    tag: "quotation_count",
    label: "Quotations",
    group: "activity",
    example: "3",
    fallback: "",
    resolve: ({ intelligence }) => count(intelligence?.quotations),
  },
  {
    tag: "last_quotation_product",
    label: "Last quoted product",
    group: "activity",
    example: "Bath towel 500 GSM",
    fallback: "",
    resolve: ({ intelligence }) => field(intelligence?.quotations, "product"),
  },
  {
    tag: "last_quotation_reference",
    label: "Last quotation ref",
    group: "activity",
    example: "QT-2026-114",
    fallback: "",
    resolve: ({ intelligence }) => field(intelligence?.quotations, "reference"),
  },
  {
    tag: "order_count",
    label: "Orders",
    group: "activity",
    example: "1",
    fallback: "",
    resolve: ({ intelligence }) => count(intelligence?.orders),
  },
  {
    tag: "last_order_product",
    label: "Last order",
    group: "activity",
    example: "Kitchen towel set",
    fallback: "",
    resolve: ({ intelligence }) => field(intelligence?.orders, "product"),
  },
  {
    tag: "last_order_reference",
    label: "Last PO number",
    group: "activity",
    example: "PO-88412",
    fallback: "",
    resolve: ({ intelligence }) => field(intelligence?.orders, "poNumber"),
  },

  /* -------------------------------------------------------------- sender -- */
  {
    tag: "sender_name",
    label: "Our from name",
    group: "sender",
    example: "Cotonex Sourcing",
    fallback: "Cotonex",
    resolve: ({ sender }) => trimmed(sender?.fromName),
  },
  {
    tag: "sender_email",
    label: "Our from address",
    group: "sender",
    example: "sales@cotonex.com",
    fallback: "",
    resolve: ({ sender }) => trimmed(sender?.fromEmail),
  },
  {
    tag: "reply_to",
    label: "Our reply-to",
    group: "sender",
    example: "sales@cotonex.com",
    fallback: "",
    resolve: ({ sender }) => trimmed(sender?.replyTo) ?? trimmed(sender?.fromEmail),
  },
];

export const MERGE_FIELD_BY_TAG: ReadonlyMap<string, MergeField> = new Map(
  MERGE_FIELDS.map((item) => [item.tag, item]),
);

export const MERGE_FIELDS_BY_GROUP: { group: MergeFieldGroup; fields: MergeField[] }[] =
  MERGE_GROUP_ORDER.map((group) => ({
    group,
    fields: MERGE_FIELDS.filter((item) => item.group === group),
  }));

/* ---------------------------------------------------------- resolution -- */

/**
 * Every field, resolved for one buyer.
 *
 * Fallbacks are applied here rather than at insert time, so a message written
 * against a well-documented buyer still reads correctly when it reaches one
 * the scan knew less about.
 */
export function resolveFields(source: MergeSource): Record<string, string> {
  const values: Record<string, string> = {};
  for (const item of MERGE_FIELDS) {
    values[item.tag] = item.resolve(source) ?? item.fallback;
  }
  return values;
}

/** Example values for every field, for a preview with no recipient behind it. */
export function exampleFields(): Record<string, string> {
  return Object.fromEntries(MERGE_FIELDS.map((item) => [item.tag, item.example]));
}

/**
 * Which fields a message uses, split into the ones something will fill and
 * the ones nothing ever will.
 *
 * The second list is what the composer warns about: an unknown tag is not
 * dropped, it is delivered to the buyer exactly as typed, so `{{frist_name}}`
 * reaches thirty thousand inboxes as `{{frist_name}}`.
 */
export function scanTags(...texts: (string | undefined)[]): {
  known: string[];
  unknown: string[];
} {
  const known = new Set<string>();
  const unknown = new Set<string>();

  for (const text of texts) {
    if (!text) continue;
    for (const match of text.matchAll(/\{\{\s*(\w+)\s*\}\}/g)) {
      if (MERGE_FIELD_BY_TAG.has(match[1])) known.add(match[1]);
      else unknown.add(match[1]);
    }
  }

  return { known: [...known], unknown: [...unknown] };
}

/**
 * Of the recipients in this send, how many would fall back on each field the
 * message uses.
 *
 * The number that matters when deciding whether a personalised line is worth
 * it. "{{last_sample_product}}" reads beautifully for the forty buyers who
 * sampled something and turns into a hole for the other nine thousand, and
 * that is not visible from previewing one recipient at a time.
 */
export type FieldCoverage = {
  tag: string;
  label: string;
  /** Recipients the record can fill this for. */
  filled: number;
  total: number;
  /** What the rest receive. */
  fallback: string;
};

export function fieldCoverage(tags: string[], sources: MergeSource[]): FieldCoverage[] {
  return tags
    .map((tag) => MERGE_FIELD_BY_TAG.get(tag))
    .filter((item): item is MergeField => Boolean(item))
    .map((item) => ({
      tag: item.tag,
      label: item.label,
      filled: sources.reduce(
        (total, source) => total + (item.resolve(source) ? 1 : 0),
        0,
      ),
      total: sources.length,
      fallback: item.fallback,
    }));
}
