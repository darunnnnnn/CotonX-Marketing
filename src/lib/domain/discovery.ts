/**
 * Buyers found in mail the ERP already holds.
 *
 * Kept beside the Repository rather than inside it: these rows are proposals
 * produced by a scan, not records the rest of the app owns. A row becomes a
 * contact only once a person accepts it, and until then it carries the signals
 * that produced its verdict so the decision can be argued with.
 */

import { supabase } from "../supabase";
import type { Verdict } from "../ingestion/types.ts";
import type { BuyerStage, LeadSource } from "../ingestion/trade.ts";
import type { Confidence } from "../enrichment/types.ts";

export type DiscoverySignal = {
  label: string;
  points: number;
  detail?: string;
};

export type DiscoveredSender = {
  id: string;
  email: string;
  mails: number;
  enquiries: number;
  lastSeen?: string;
  verdict: Verdict;
  score: number;
  excludedReason?: string;
  signals: DiscoverySignal[];
  name?: string;
  designation?: string;
  company?: string;
  phone?: string;
  countryCode?: string;
  countryConfidence?: Confidence;
  countryClues: string[];
  countryConflict?: string;
  decision?: "accepted" | "rejected";
  decidedAt?: string;
  /** Every connected mailbox this sender corresponded with. */
  mailboxes: string[];

  /* ---- the buying relationship, added by the trade pass ----------------- */
  /* All optional: a row scanned before that pass exists has none of them,
     and must still load and still export rather than breaking the screen. */

  /** Current position in the buying process. One of the fifteen stages. */
  stage?: BuyerStage;
  /** Every stage ever evidenced. History, not the current state. */
  stageTags?: BuyerStage[];
  stageReason?: string;

  firstContactAt?: string;
  lastMessageAt?: string;
  /** The last time *they* wrote, which is what says a follow-up is overdue. */
  lastReplyAt?: string;
  lastSubject?: string;
  threadCount?: number;
  summary?: string;

  website?: string;
  city?: string;
  address?: string;
  whatsapp?: string;
  companyType?: string;
  otherEmails?: string[];
  /** info@ and the like: a company, not a person. */
  sharedAddress?: boolean;

  productInterests?: string[];
  materials?: string[];
  certifications?: string[];
  specifications?: string[];

  samples?: unknown[];
  quotations?: unknown[];
  orders?: unknown[];
  threads?: unknown[];
  nextAction?: { owner?: string; what?: string; dueAt?: string };

  leadSource?: LeadSource;
  leadSourceEvidence?: string;

  /** They asked us to stop. Absolute. */
  optedOut?: boolean;
  optOutEvidence?: { subject?: string; date?: string };

  /** The real buyer, recovered from a form notification. */
  forwardedFrom?: {
    name?: string;
    email?: string;
    phone?: string;
    company?: string;
    country?: string;
  };
};

/** One connected mailbox, and how much it found. */
export type MailboxSummary = {
  mailbox: string;
  senders: number;
  buyers: number;
  review: number;
  notBuyers: number;
  withCountry: number;
  withName: number;
  withPhone: number;
  earliest?: string;
  latest?: string;
  lastScan?: string;
};

/** How far a mailbox scan has got. Overwritten as it runs. */
export type ScanStatus = "collecting" | "processing" | "complete" | "stalled";

export type MailboxScan = {
  mailbox: string;
  status: ScanStatus;
  /** What it is doing, in words a person would use. */
  phase?: string;
  messagesRead: number;
  /** The scan reads newest to oldest, so this is how far back it has got. */
  oldestReached?: string;
  newestDate?: string;
  targetDate?: string;
  /** Share of the date range covered. Exact: both ends are known. */
  percent: number;
  ratePerSec?: number;
  /** A forecast, not a measurement - see the migration. */
  etaSeconds?: number;
  estimatedTotal?: number;
  note?: string;
  startedAt?: string;
  updatedAt: string;
};

/* The generated database types are regenerated after a migration lands; this
   table is addressed loosely so a pending regeneration cannot break the build. */
type Row = Record<string, unknown>;

type QueryResult = {
  data: unknown;
  error: { message: string } | null;
  count: number | null;
};

/**
 * A deliberately small view of a PostgREST query.
 *
 * The real builder type is enormous, and the current client parses filter
 * strings at the type level — `.or("email.ilike.*x*,company.ilike.*x*")`
 * chained onto a table the generated types do not know about made the
 * compiler run out of memory and die, rather than merely being slow.
 *
 * So the chain is typed by hand, once, with exactly the methods used here.
 * It is less safe than the generated types would be and more honest than a
 * build that cannot run: the shape of the result is still checked, and the
 * column names were never checked by those types for this table anyway,
 * since it is addressed with a cast.
 */
interface SenderQueryBuilder extends PromiseLike<QueryResult> {
  eq(column: string, value: unknown): SenderQueryBuilder;
  is(column: string, value: unknown): SenderQueryBuilder;
  not(column: string, operator: string, value: unknown): SenderQueryBuilder;
  contains(column: string, value: unknown): SenderQueryBuilder;
  in(column: string, values: readonly unknown[]): SenderQueryBuilder;
  or(filters: string): SenderQueryBuilder;
  order(column: string, options?: { ascending?: boolean }): SenderQueryBuilder;
  range(from: number, to: number): PromiseLike<QueryResult>;
}

const sendersTable = () =>
  supabase.from("discovered_senders" as never) as unknown as {
    select(
      columns: string,
      options?: { count?: "exact" | "planned" | "estimated"; head?: boolean },
    ): SenderQueryBuilder;
  };

const text = (value: unknown): string | undefined =>
  typeof value === "string" && value.length > 0 ? value : undefined;

/** A text[] column, as an array that is always safe to map over. */
const strings = (value: unknown): string[] =>
  Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : [];

/** A jsonb array column. Shape is checked where it is read, not here. */
const rows = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const toSender = (row: Row): DiscoveredSender => ({
  id: String(row.id),
  email: String(row.email),
  mails: Number(row.mails ?? 0),
  enquiries: Number(row.enquiries ?? 0),
  lastSeen: text(row.last_seen),
  verdict: row.verdict as Verdict,
  score: Number(row.score ?? 0),
  excludedReason: text(row.excluded_reason),
  signals: Array.isArray(row.signals) ? (row.signals as DiscoverySignal[]) : [],
  name: text(row.contact_name),
  designation: text(row.designation),
  company: text(row.company),
  phone: text(row.phone),
  countryCode: text(row.country_code),
  countryConfidence: text(row.country_confidence) as Confidence | undefined,
  countryClues: Array.isArray(row.country_clues) ? (row.country_clues as string[]) : [],
  countryConflict: text(row.country_conflict),
  decision: text(row.decision) as DiscoveredSender["decision"],
  decidedAt: text(row.decided_at),
  mailboxes: Array.isArray(row.mailboxes) ? (row.mailboxes as string[]) : [],

  /* The trade pass. Every one of these is absent on a row written before
     the migration, and `strings`/`rows` return [] rather than undefined so
     a caller never has to guard a `.map`. */
  stage: text(row.stage) as BuyerStage | undefined,
  stageTags: strings(row.stage_tags) as BuyerStage[],
  stageReason: text(row.stage_reason),

  firstContactAt: text(row.first_contact_at),
  lastMessageAt: text(row.last_message_at),
  lastReplyAt: text(row.last_reply_at),
  lastSubject: text(row.last_subject),
  threadCount: row.thread_count === null || row.thread_count === undefined
    ? undefined
    : Number(row.thread_count),
  summary: text(row.summary),

  website: text(row.website),
  city: text(row.city),
  address: text(row.address),
  whatsapp: text(row.whatsapp),
  companyType: text(row.company_type),
  otherEmails: strings(row.other_emails),
  sharedAddress: row.shared_address === true,

  productInterests: strings(row.product_interests),
  materials: strings(row.materials),
  certifications: strings(row.certifications),
  specifications: strings(row.specifications),

  samples: rows(row.samples),
  quotations: rows(row.quotations),
  orders: rows(row.orders),
  threads: rows(row.threads),
  nextAction: isObject(row.next_action)
    ? (row.next_action as DiscoveredSender["nextAction"])
    : undefined,

  leadSource: text(row.lead_source) as LeadSource | undefined,
  leadSourceEvidence: text(row.lead_source_evidence),

  optedOut: row.opted_out === true,
  optOutEvidence: isObject(row.opt_out_evidence)
    ? (row.opt_out_evidence as DiscoveredSender["optOutEvidence"])
    : undefined,

  forwardedFrom: isObject(row.forwarded_from)
    ? (row.forwarded_from as DiscoveredSender["forwardedFrom"])
    : undefined,
});

/**
 * The connected mailboxes, busiest first.
 *
 * Read from the mailbox_summary view rather than counted in the browser: the
 * counts have to agree with the table whatever the page happens to have
 * loaded, and a client-side tally of a paged list is a count of what arrived,
 * not of what exists.
 */
export async function listMailboxes(): Promise<MailboxSummary[]> {
  const { data, error } = await supabase
    .from("mailbox_summary" as never)
    .select("*")
    .order("senders", { ascending: false });

  if (error) throw new Error(`listMailboxes: ${error.message}`);

  return ((data ?? []) as Row[]).map((row) => ({
    mailbox: String(row.mailbox),
    senders: Number(row.senders ?? 0),
    buyers: Number(row.buyers ?? 0),
    review: Number(row.review ?? 0),
    notBuyers: Number(row.not_buyers ?? 0),
    withCountry: Number(row.with_country ?? 0),
    withName: Number(row.with_name ?? 0),
    withPhone: Number(row.with_phone ?? 0),
    earliest: text(row.earliest),
    latest: text(row.latest),
    lastScan: text(row.last_scan),
  }));
}

/** Scans that have been started, most recently updated first. */
export async function listMailboxScans(): Promise<MailboxScan[]> {
  const { data, error } = await supabase
    .from("mailbox_scans" as never)
    .select("*")
    .order("updated_at", { ascending: false });

  if (error) throw new Error(`listMailboxScans: ${error.message}`);

  const number = (value: unknown): number | undefined =>
    value === null || value === undefined ? undefined : Number(value);

  return ((data ?? []) as Row[]).map((row) => ({
    mailbox: String(row.mailbox),
    status: row.status as ScanStatus,
    phase: text(row.phase),
    messagesRead: Number(row.messages_read ?? 0),
    oldestReached: text(row.oldest_reached),
    newestDate: text(row.newest_date),
    targetDate: text(row.target_date),
    percent: Number(row.percent ?? 0),
    ratePerSec: number(row.rate_per_sec),
    etaSeconds: number(row.eta_seconds),
    estimatedTotal: number(row.estimated_total),
    note: text(row.note),
    startedAt: text(row.started_at),
    updatedAt: String(row.updated_at),
  }));
}

/* ------------------------------------------------------- browsing it -- */

/**
 * Which senders to show.
 *
 * Every field here is applied by the database, not by the browser. That is
 * the whole point of this type: the first version of these screens fetched
 * the table and filtered it in memory, which worked at a few hundred rows
 * and stopped working at thirty-eight thousand — about 25 MB over 39
 * sequential requests before anything appeared, which reads as a hang.
 */
export type SenderQuery = {
  verdict?: Verdict | "all";
  /** A country code, "all", or "__none" for senders whose country is unknown. */
  country?: string;
  /** Only senders this mailbox corresponded with. */
  mailbox?: string;
  search?: string;
  undecidedOnly?: boolean;
  /** One of the fifteen buying stages, "all", or "__none" for un-analysed. */
  stage?: BuyerStage | "all" | "__none";
  /** Only senders interested in this product category. */
  interest?: string;
  /**
   * Hide anyone who asked not to be contacted.
   *
   * Not the default, and deliberately so. The requirement says to keep an
   * opted-out buyer in the database and flag them, not to delete them — the
   * record is still history worth having. It is the *campaign* that must
   * never touch them, and that is enforced where a send is built, not by
   * hiding the row from the person reading the database.
   */
  contactableOnly?: boolean;
  limit?: number;
  offset?: number;
};

export type SenderPage = {
  rows: DiscoveredSender[];
  /** How many match the query in total, not how many were returned. */
  total: number;
};

/**
 * PostgREST's `or` takes a comma-separated list of filters, so a needle
 * containing a comma, a bracket or a quote would be read as syntax rather
 * than as text. Stripped rather than escaped: these characters do not appear
 * in an address or a company name worth searching for, and a search box
 * should never be able to produce a request error.
 */
const searchable = (value: string) => value.trim().replace(/[,()"*\\]/g, " ").trim();

/** One page of senders, filtered and counted by the database. */
export async function listDiscoveredSenders(query: SenderQuery = {}): Promise<SenderPage> {
  const limit = query.limit ?? 100;
  const offset = query.offset ?? 0;

  /* `exact` so the screen can say "showing 100 of 2,471" rather than leaving
     someone to guess whether there is more. It costs a second scan, which at
     this size is milliseconds. */
  let builder = sendersTable().select("*", { count: "exact" });

  if (query.verdict && query.verdict !== "all") builder = builder.eq("verdict", query.verdict);
  if (query.undecidedOnly) builder = builder.is("decision", null);
  if (query.mailbox) builder = builder.contains("mailboxes", [query.mailbox]);

  if (query.stage === "__none") builder = builder.is("stage", null);
  else if (query.stage && query.stage !== "all") builder = builder.eq("stage", query.stage);

  if (query.interest) builder = builder.contains("product_interests", [query.interest]);
  if (query.contactableOnly) builder = builder.eq("opted_out", false);

  if (query.country === "__none") builder = builder.is("country_code", null);
  else if (query.country && query.country !== "all") {
    builder = builder.eq("country_code", query.country);
  }

  const needle = searchable(query.search ?? "");
  if (needle) {
    builder = builder.or(
      ["email", "company", "contact_name", "designation"]
        .map((column) => `${column}.ilike.*${needle}*`)
        .join(","),
    );
  }

  const { data, error, count } = await builder
    .order("score", { ascending: false })
    .order("email", { ascending: true })
    .range(offset, offset + limit - 1);

  if (error) throw new Error(`listDiscoveredSenders: ${error.message}`);

  return { rows: ((data ?? []) as Row[]).map(toSender), total: count ?? 0 };
}

/* ---------------------------------------------------------- counting -- */

export type DiscoveryTotals = {
  total: number;
  buyers: number;
  review: number;
  withCountry: number;
  disputed: number;
};

/**
 * The numbers on the Discovery tiles, counted in the database.
 *
 * Five head requests rather than one function call, deliberately: it needs
 * no migration, so the screen is correct on any project the moment the code
 * is deployed. Each is a count with a filter and no rows returned, which is
 * milliseconds. `discovery_totals` in the matching migration does the same
 * thing in one round trip, and is worth applying, but nothing depends on it.
 */
export async function discoveryTotals(mailbox?: string): Promise<DiscoveryTotals> {
  /* Written out one filter at a time rather than through a helper that takes
     a query builder and returns one. PostgREST's builder type is enormous,
     and threading it through a higher-order function made the compiler run
     out of memory outright. */
  const count = async (column?: string, value?: string): Promise<number> => {
    let builder = sendersTable().select("id", { count: "exact", head: true });

    if (mailbox) builder = builder.contains("mailboxes", [mailbox]);
    if (column === "verdict" && value) builder = builder.eq("verdict", value);
    if (column === "has_country") builder = builder.not("country_code", "is", null);
    if (column === "disputed") builder = builder.not("country_conflict", "is", null);

    const { count: found, error } = await builder;
    if (error) throw new Error(`discoveryTotals: ${error.message}`);
    return found ?? 0;
  };

  const [total, buyers, review, withCountry, disputed] = await Promise.all([
    count(),
    count("verdict", "buyer"),
    count("verdict", "review"),
    count("has_country"),
    count("disputed"),
  ]);

  return { total, buyers, review, withCountry, disputed };
}

export type CountryCount = { code: string; senders: number };

/**
 * The countries present, busiest first, for the filter dropdown.
 *
 * The list has to describe the whole table rather than the page on screen,
 * or the filter offers only the countries already visible — useless exactly
 * when the list is too long to read. That needs a grouped count, which
 * PostgREST will not do, so it comes from a database function.
 *
 * Returns nothing if that function has not been created yet. The caller
 * falls back to the countries in the rows it has; the screen is a little
 * poorer and still works.
 */
export async function discoveryCountries(mailbox?: string): Promise<CountryCount[]> {
  const client = supabase as unknown as {
    rpc(
      name: string,
      args: Record<string, unknown>,
    ): PromiseLike<{ data: unknown; error: { message: string } | null }>;
  };

  const { data, error } = await client.rpc("discovery_countries", {
    p_mailbox: mailbox ?? null,
  });

  if (error || !Array.isArray(data)) return [];

  return (data as Row[])
    .map((row) => ({ code: String(row.country_code), senders: Number(row.senders ?? 0) }))
    .filter((row) => row.code.length > 0);
}

export type StageCount = { stage: BuyerStage; senders: number };

/**
 * Senders per buying stage, counted by the database.
 *
 * Same shape and same reasoning as `discoveryCountries`: the filter has to
 * offer every stage in the table, not only the ones on the page, and
 * PostgREST will not group. Returns nothing if the function has not been
 * created yet, and the caller falls back to counting what it has.
 */
export async function discoveryStages(mailbox?: string): Promise<StageCount[]> {
  const client = supabase as unknown as {
    rpc(
      name: string,
      args: Record<string, unknown>,
    ): PromiseLike<{ data: unknown; error: { message: string } | null }>;
  };

  const { data, error } = await client.rpc("discovery_stages", {
    p_mailbox: mailbox ?? null,
  });

  if (error || !Array.isArray(data)) return [];

  return (data as Row[])
    .map((row) => ({ stage: String(row.stage) as BuyerStage, senders: Number(row.senders ?? 0) }))
    .filter((row) => row.stage.length > 0);
}

/* ---------------------------------------------------------- exporting -- */

/** How far an export has got, so a thirty-thousand-row read can be watched. */
export type ExportProgress = { read: number; total: number };

/**
 * Every sender matching a query, read in pages.
 *
 * PostgREST caps a response at a thousand rows, so "give me the whole
 * database" is necessarily a loop, and at thirty-eight thousand senders it is
 * a loop that takes long enough to need a progress callback — the first
 * version of the discovery screen fetched the table in one go and read as a
 * hang, which is the mistake this avoids repeating.
 *
 * The page size is the server's own limit rather than something larger,
 * because asking for more does not get more; it gets a silently truncated
 * page, which is how an export quietly loses rows.
 */
export async function readAllSenders(
  query: SenderQuery = {},
  onProgress?: (progress: ExportProgress) => void,
): Promise<DiscoveredSender[]> {
  const PAGE = 1000;
  const collected: DiscoveredSender[] = [];

  for (let offset = 0; ; offset += PAGE) {
    const page = await listDiscoveredSenders({ ...query, limit: PAGE, offset });
    collected.push(...page.rows);

    onProgress?.({ read: collected.length, total: page.total });

    /* Stop on a short page as well as on the count: if a row is deleted
       mid-read the count moves, and trusting it alone loops forever. */
    if (page.rows.length < PAGE || collected.length >= page.total) break;
  }

  return collected;
}

/**
 * Records a human decision. The timestamp is set here rather than defaulted in
 * the table so that clearing a decision also clears its timestamp — the CHECK
 * constraint refuses one without the other.
 */
export async function decideSender(
  id: string,
  decision: "accepted" | "rejected" | null,
): Promise<void> {
  const { error } = await supabase
    .from("discovered_senders" as never)
    .update({
      decision,
      decided_at: decision ? new Date().toISOString() : null,
    } as never)
    .eq("id", id);

  if (error) throw new Error(`decideSender: ${error.message}`);
}

/**
 * What the scan knows about a given set of addresses, for a send.
 *
 * Keyed by lower-cased address rather than by id, because the caller has
 * contacts and a contact has no pointer back to the discovered row it came
 * from — the address is the only thing the two sides share.
 *
 * Fetched in chunks: PostgREST puts the whole `in` list in the URL, and an
 * audience of nine thousand addresses in one query exceeds what the server
 * will accept. Chunking here rather than at the call site means no caller has
 * to know that.
 */
export async function loadIntelligence(
  emails: string[],
): Promise<Map<string, DiscoveredSender>> {
  const found = new Map<string, DiscoveredSender>();

  const unique = [...new Set(emails.map((email) => email.toLowerCase().trim()).filter(Boolean))];
  const CHUNK = 200;

  for (let offset = 0; offset < unique.length; offset += CHUNK) {
    const batch = unique.slice(offset, offset + CHUNK);
    const { data, error } = await sendersTable().select("*").in("email", batch);

    /* A failure here must not stop a send. The message still goes out, with
       the fields this would have filled falling back — which is exactly what
       happens for a contact the scan never saw, and is a great deal better
       than a broadcast that aborts because a lookup timed out. */
    if (error) {
      console.warn(`loadIntelligence: ${error.message}`);
      continue;
    }

    for (const row of (data as Row[] | null) ?? []) {
      const sender = toSender(row);
      found.set(sender.email.toLowerCase(), sender);
    }
  }

  return found;
}

/** A scan that has not finished: still reading, still sorting, or stalled. */
export const isActive = (scan?: MailboxScan): boolean => !!scan && scan.status !== "complete";
