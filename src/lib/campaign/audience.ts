/**
 * Audience resolution for broadcasts.
 *
 * Pure functions over the domain model — no I/O, no React — so the rules that
 * decide who receives a bulk send are testable on their own and identical
 * whether they run in the browser or in an Edge Function.
 *
 * Two questions are kept deliberately separate:
 *
 *   1. Does this contact *match* the filter? (region, status, role, industry)
 *   2. Is this contact *contactable* at all? (suppressed, do-not-contact,
 *      unverified, owned by a human)
 *
 * They are separate because the UI needs both answers. A contact who matches
 * the region but is blocked should still appear in the audience table, greyed
 * out and labelled, rather than silently vanishing — otherwise the count on
 * screen never reconciles with the count in the database and the person
 * building the send stops trusting the tool.
 */

import { HUMAN_OWNED } from "../domain/types";
import type {
  AudienceFilter,
  Company,
  Contact,
  Id,
  Suppression,
} from "../domain/types";
import type { MergeIntelligence } from "./mergeFields";

export type BlockReason =
  | "human_owned"
  | "opted_out"
  | "do_not_contact"
  | "suppressed"
  | "unverified"
  | "no_company";

export const BLOCK_LABELS: Record<BlockReason, string> = {
  human_owned: "A human is already talking to them",
  opted_out: "Asked us in writing to stop",
  do_not_contact: "Marked do-not-contact",
  suppressed: "Unsubscribed or bounced",
  unverified: "Not verified yet",
  no_company: "No company record",
};

export const BLOCK_SHORT: Record<BlockReason, string> = {
  human_owned: "Sales owns",
  opted_out: "Opted out",
  do_not_contact: "Do not contact",
  suppressed: "Suppressed",
  unverified: "Unverified",
  no_company: "No company",
};

/** Everything the discovery scan knows about one address, keyed by address. */
export type IntelligenceIndex = ReadonlyMap<string, MergeIntelligence>;

export type AudienceRow = {
  contact: Contact;
  company?: Company;
  /**
   * What the scan worked out about this buyer. Carried on the row so the
   * composer can preview a personalised line against real data and the send
   * worker can fill the same fields, from the same source, without a second
   * lookup that could disagree.
   */
  intelligence?: MergeIntelligence;
  /** Why this contact cannot be mailed, if they cannot. */
  blocked?: BlockReason;
  /** Whether this row is in the send as the audience currently stands. */
  selected: boolean;
};

export type Audience = {
  rows: AudienceRow[];
  /** The rows that would actually be mailed. */
  recipients: AudienceRow[];
  /** How many contacts matched the filter before contactability was applied. */
  matched: number;
  /** Blocked counts by reason, for the summary strip. */
  blockedTally: Partial<Record<BlockReason, number>>;
  /** Recipient counts by country, for the breakdown panel. */
  byCountry: { code: string; name: string; count: number }[];
};

const dayMs = 86_400_000;

/** The address-level blocks, as one set per call rather than per contact. */
function suppressionSets(suppressions: Suppression[]) {
  const emails = new Set<string>();
  const domains = new Set<string>();
  for (const item of suppressions) {
    if (item.scope === "domain") domains.add(item.value.toLowerCase());
    else emails.add(item.value.toLowerCase());
  }
  return { emails, domains };
}

/**
 * Whether a contact can be mailed at all, regardless of any filter.
 *
 * The order matters: `human_owned` is checked before suppression because a
 * contact who replied is both, and "sales owns this conversation" is the more
 * useful thing to tell the person building the send.
 */
export function blockReason(
  contact: Contact,
  company: Company | undefined,
  suppressed: { emails: Set<string>; domains: Set<string> },
  intelligence?: MergeIntelligence,
): BlockReason | undefined {
  /* An opt-out outranks everything, including "no company record". The
     requirement calls it absolute, and a row that is blocked for a reason
     that could later be fixed — add the company, tick verified — would
     become sendable again the moment somebody fixed it. */
  if (intelligence?.optedOut) return "opted_out";
  if (!company) return "no_company";
  if (HUMAN_OWNED.includes(contact.status)) return "human_owned";
  if (contact.doNotContact) return "do_not_contact";

  const email = contact.email.toLowerCase();
  const domain = email.split("@")[1] ?? "";
  if (suppressed.emails.has(email) || (domain && suppressed.domains.has(domain))) {
    return "suppressed";
  }

  if (!contact.verified) return "unverified";
  return undefined;
}

/** Whether a contact matches the filter's criteria, ignoring contactability. */
export function matchesFilter(
  contact: Contact,
  company: Company | undefined,
  filter: AudienceFilter,
  now = Date.now(),
): boolean {
  if (filter.countryCodes.length > 0 && !filter.countryCodes.includes(company?.countryCode ?? "")) {
    return false;
  }
  if (filter.statuses.length > 0 && !filter.statuses.includes(contact.status)) return false;
  if (filter.rolePriorities.length > 0 && !filter.rolePriorities.includes(contact.rolePriority)) {
    return false;
  }
  if (filter.buyingRolesOnly && contact.rolePriority !== "high") return false;
  if (filter.verifiedOnly && !contact.verified) return false;

  if (filter.industries.length > 0) {
    const industry = company?.industry ?? "";
    if (!filter.industries.includes(industry)) return false;
  }

  if (filter.notContactedInDays !== undefined) {
    /* Never contacted satisfies "not contacted in N days" — the whole point of
       the filter is finding people who are due a message. */
    if (contact.lastTouchAt) {
      const since = now - new Date(contact.lastTouchAt).getTime();
      if (since < filter.notContactedInDays * dayMs) return false;
    }
  }

  if (filter.search) {
    const needle = filter.search.toLowerCase().trim();
    if (needle) {
      const hay = [contact.name, contact.email, contact.designation, company?.name, company?.domain]
        .filter(Boolean)
        .join(" ")
        .toLowerCase();
      if (!hay.includes(needle)) return false;
    }
  }

  return true;
}

/**
 * Builds the full audience: every contact the filter touches, which of them
 * will actually be mailed, and why the rest will not.
 */
export function resolveAudience(
  filter: AudienceFilter,
  contacts: Contact[],
  companies: Company[],
  suppressions: Suppression[] = [],
  now = Date.now(),
  intelligence: IntelligenceIndex = new Map(),
): Audience {
  const companyById = new Map(companies.map((company) => [company.id, company]));
  const suppressed = suppressionSets(suppressions);
  const include = new Set(filter.includeIds ?? []);
  const exclude = new Set(filter.excludeIds ?? []);

  const rows: AudienceRow[] = [];
  const blockedTally: Partial<Record<BlockReason, number>> = {};
  let matched = 0;

  for (const contact of contacts) {
    const company = companyById.get(contact.companyId);
    const hit = matchesFilter(contact, company, filter, now);

    /* A hand-picked contact joins the audience even when the filter would not
       have found them; the person ticking the box is the better authority. */
    if (!hit && !include.has(contact.id)) continue;
    matched += 1;

    const known = intelligence.get(contact.email.toLowerCase());
    const blocked = blockReason(contact, company, suppressed, known);
    if (blocked) blockedTally[blocked] = (blockedTally[blocked] ?? 0) + 1;

    rows.push({
      contact,
      company,
      intelligence: known,
      blocked,
      /* An explicit untick always wins — including over an explicit tick,
         because unticking is the more recent, more deliberate act. */
      selected: !blocked && !exclude.has(contact.id),
    });
  }

  rows.sort((a, b) => {
    /* Sendable rows first, then by company so the table reads as a client
       list rather than a database dump. */
    if (a.selected !== b.selected) return a.selected ? -1 : 1;
    return (a.company?.name ?? "").localeCompare(b.company?.name ?? "");
  });

  const recipients = rows.filter((row) => row.selected);

  const countryCounts = new Map<string, { code: string; name: string; count: number }>();
  for (const row of recipients) {
    const code = row.company?.countryCode ?? "??";
    const entry = countryCounts.get(code) ?? {
      code,
      name: row.company?.country ?? "Unknown",
      count: 0,
    };
    entry.count += 1;
    countryCounts.set(code, entry);
  }

  return {
    rows,
    recipients,
    matched,
    blockedTally,
    byCountry: [...countryCounts.values()].sort((a, b) => b.count - a.count),
  };
}

/**
 * Applies a tick or untick to a filter.
 *
 * Kept here rather than in the component because "selected" is derived from
 * the filter, not held separately — two sources of truth for who is in a send
 * is exactly the bug that mails the wrong list.
 */
export function toggleContact(filter: AudienceFilter, id: Id, selected: boolean): AudienceFilter {
  const include = new Set(filter.includeIds ?? []);
  const exclude = new Set(filter.excludeIds ?? []);

  if (selected) {
    exclude.delete(id);
    include.add(id);
  } else {
    include.delete(id);
    exclude.add(id);
  }

  return { ...filter, includeIds: [...include], excludeIds: [...exclude] };
}

/** Clears every manual tick, returning the audience to what the filter says. */
export function clearManualSelection(filter: AudienceFilter): AudienceFilter {
  return { ...filter, includeIds: [], excludeIds: [] };
}

/** Unticks every row currently in the audience. */
export function deselectAll(filter: AudienceFilter, audience: Audience): AudienceFilter {
  return {
    ...filter,
    includeIds: [],
    excludeIds: audience.rows.map((row) => row.contact.id),
  };
}

/** A one-line description of a filter, for the list and review screens. */
export function describeFilter(filter: AudienceFilter): string {
  const parts: string[] = [];

  parts.push(
    filter.countryCodes.length === 0
      ? "All countries"
      : filter.countryCodes.length <= 4
        ? filter.countryCodes.join(", ")
        : `${filter.countryCodes.length} countries`,
  );

  if (filter.statuses.length > 0) parts.push(`${filter.statuses.length} statuses`);
  if (filter.industries.length > 0) parts.push(filter.industries.join(", "));
  if (filter.buyingRolesOnly) parts.push("buying roles");
  if (filter.verifiedOnly) parts.push("verified");
  if (filter.notContactedInDays !== undefined) {
    parts.push(`quiet ${filter.notContactedInDays}+ days`);
  }
  if (filter.search) parts.push(`"${filter.search}"`);

  const picked = filter.includeIds?.length ?? 0;
  const dropped = filter.excludeIds?.length ?? 0;
  if (dropped > 0) parts.push(`${dropped} removed by hand`);
  else if (picked > 0) parts.push(`${picked} added by hand`);

  return parts.join(" · ");
}
