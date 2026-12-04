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

const text = (value: unknown): string | undefined =>
  typeof value === "string" && value.length > 0 ? value : undefined;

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

/**
 * PostgREST caps a response at 1,000 rows, so a plain select silently returns
 * a prefix of the table and every total on the screen is wrong. Paged
 * explicitly rather than by raising the server limit, which would only move
 * the cliff further out.
 */
export async function listDiscoveredSenders(): Promise<DiscoveredSender[]> {
  const PAGE = 1000;
  const rows: Row[] = [];

  for (let from = 0; ; from += PAGE) {
    const { data, error } = await supabase
      .from("discovered_senders" as never)
      .select("*")
      .order("score", { ascending: false })
      .order("email", { ascending: true })
      .range(from, from + PAGE - 1);

    if (error) throw new Error(`listDiscoveredSenders: ${error.message}`);

    const page = (data ?? []) as Row[];
    rows.push(...page);
    if (page.length < PAGE) break;
  }

  return rows.map(toSender);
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

/** A scan that has not finished: still reading, still sorting, or stalled. */
export const isActive = (scan?: MailboxScan): boolean => !!scan && scan.status !== "complete";
