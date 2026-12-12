/**
 * The broadcast engine: turning an audience and a message into a set of
 * recipients, and turning recipients back into the numbers the report screen
 * shows.
 *
 * Pure, like the sequence engine next door. Nothing here sends anything —
 * sending goes through the provider seam in lib/sending.
 */

import { nextSendSlot } from "../domain/countries";
import {
  MERGE_FIELDS,
  MERGE_FIELDS_BY_GROUP,
  MERGE_GROUP_LABELS,
  fieldCoverage,
  resolveFields,
  scanTags,
} from "./mergeFields";
import type {
  MergeCompany,
  MergeContact,
  MergeField,
  MergeIntelligence,
  MergeSource,
} from "./mergeFields";
import type {
  Broadcast,
  BroadcastClick,
  BroadcastRecipient,
  Id,
} from "../domain/types";
import type { Audience, AudienceRow } from "./audience";

/* ------------------------------------------------------------- merging -- */

/*
 * The field catalogue lives in mergeFields.ts. It is not re-declared here,
 * because this module used to carry a six-item list of its own and that list
 * is precisely what fell out of step with the database — the scan learned to
 * record a buyer's samples, stage, certifications and order history, and the
 * composer went on offering first name, company and country.
 */

export type { MergeContact, MergeCompany, MergeIntelligence, MergeSource, MergeField };

export { MERGE_FIELDS, MERGE_FIELDS_BY_GROUP, MERGE_GROUP_LABELS, fieldCoverage };

/**
 * The old six-field list, kept as a view over the catalogue so nothing that
 * imported it breaks. New code should read MERGE_FIELDS_BY_GROUP instead.
 */
export const MERGE_TAGS = MERGE_FIELDS.map(({ tag, label, example }) => ({ tag, label, example }));

export type MergeTag = { tag: string; label: string; example: string };

/**
 * Values for one contact — every field the catalogue knows, not a subset.
 *
 * Both call shapes are accepted: `mergeValues(source)` for everything, and
 * the original `mergeValues(contact, company)` for the callers that have
 * nothing more than those two.
 */
export function mergeValues(
  sourceOrContact: MergeSource | MergeContact,
  company?: MergeCompany,
): Record<string, string> {
  const source: MergeSource =
    "contact" in sourceOrContact
      ? (sourceOrContact as MergeSource)
      : { contact: sourceOrContact as MergeContact, company };
  return resolveFields(source);
}

/** Fills {{merge_tags}}. An unknown tag is left exactly as written. */
export function fillTags(text: string, values: Record<string, string>): string {
  return text.replace(/\{\{\s*(\w+)\s*\}\}/g, (match, key: string) => values[key] ?? match);
}

export function renderMessage(
  broadcast: Pick<Broadcast, "subject" | "body" | "preheader"> &
    Partial<Pick<Broadcast, "fromName" | "fromEmail" | "replyTo">>,
  contact: MergeContact,
  company?: MergeCompany,
  intelligence?: MergeIntelligence,
  now?: Date,
): { subject: string; body: string; preheader?: string } {
  const values = resolveFields({
    contact,
    company,
    intelligence,
    sender: {
      fromName: broadcast.fromName,
      fromEmail: broadcast.fromEmail,
      replyTo: broadcast.replyTo,
    },
    now,
  });
  return {
    subject: fillTags(broadcast.subject, values),
    body: fillTags(broadcast.body, values),
    preheader: broadcast.preheader ? fillTags(broadcast.preheader, values) : undefined,
  };
}

/** Tags used in the message that nothing will ever fill, so the composer can say so. */
export function unknownTags(
  broadcast: Pick<Broadcast, "subject" | "body"> & Partial<Pick<Broadcast, "preheader">>,
): string[] {
  return scanTags(broadcast.subject, broadcast.body, broadcast.preheader).unknown;
}

/** Tags the message uses that the catalogue can fill. */
export function usedTags(
  broadcast: Pick<Broadcast, "subject" | "body"> & Partial<Pick<Broadcast, "preheader">>,
): string[] {
  return scanTags(broadcast.subject, broadcast.body, broadcast.preheader).known;
}

/** Links in the body, so the report can show which ones were clicked. */
export function extractLinks(body: string): string[] {
  const found = new Set<string>();
  for (const match of body.matchAll(/https?:\/\/[^\s<>"')]+/gi)) {
    found.add(match[0].replace(/[.,;:]+$/, ""));
  }
  return [...found];
}

/* ---------------------------------------------------------- recipients -- */

let seq = 0;
const localId = (prefix: string) => `${prefix}-${Date.now().toString(36)}-${(seq += 1)}`;

/**
 * Freezes an audience into recipient rows.
 *
 * Contact details are copied rather than referenced on purpose: a report on a
 * send from three months ago must show the address it actually went to, not
 * whatever that contact's record says today.
 */
export function buildRecipients(
  broadcast: Broadcast,
  audience: Audience,
  now = new Date(),
): BroadcastRecipient[] {
  return audience.recipients.map((row: AudienceRow) => {
    const code = row.company?.countryCode ?? "";
    /* Respecting the send window spreads a send across each market's working
       hours. Without it everything goes at once, which is what you want when
       the message is time-critical and not what you want otherwise. */
    const sendAt = broadcast.respectSendWindow && code ? nextSendSlot(code, now) : now;

    return {
      id: localId("rcp"),
      broadcastId: broadcast.id,
      contactId: row.contact.id,
      email: row.contact.email,
      contactName: row.contact.name,
      companyName: row.company?.name,
      countryCode: code || undefined,
      status: "pending",
      sendAtUtc: sendAt.toISOString(),
      openCount: 0,
      clickCount: 0,
    };
  });
}

/* --------------------------------------------------------------- stats -- */

export type BroadcastStats = {
  recipients: number;
  pending: number;
  sent: number;
  delivered: number;
  opened: number;
  clicked: number;
  replied: number;
  bounced: number;
  unsubscribed: number;
  complained: number;
  failed: number;
  skipped: number;
  totalOpens: number;
  totalClicks: number;
  /* Rates as percentages, 0–100. */
  deliveryRate: number;
  openRate: number;
  clickRate: number;
  /** Clicks as a share of opens — how compelling the message was, not the subject line. */
  clickToOpenRate: number;
  replyRate: number;
  bounceRate: number;
  unsubscribeRate: number;
};

const rate = (part: number, whole: number) => (whole > 0 ? (part / whole) * 100 : 0);

/**
 * The headline numbers.
 *
 * Every rate is over *delivered*, not over *sent* — a bounced address never
 * had the chance to open anything, so counting it in the denominator quietly
 * understates every campaign. This is what the ESPs do, and matching them
 * means the numbers here can be compared with the numbers there.
 */
export function computeStats(recipients: BroadcastRecipient[]): BroadcastStats {
  const count = (predicate: (row: BroadcastRecipient) => boolean) =>
    recipients.reduce((total, row) => total + (predicate(row) ? 1 : 0), 0);

  const total = recipients.length;
  const sent = count((row) => Boolean(row.sentAt));
  const bounced = count((row) => row.status === "bounced");
  /* Anything that left and did not bounce is treated as delivered; a provider
     that reports delivery explicitly will set deliveredAt and override this. */
  const explicitlyDelivered = count((row) => Boolean(row.deliveredAt));
  const delivered = Math.max(explicitlyDelivered, sent - bounced);

  const opened = count((row) => row.openCount > 0);
  const clicked = count((row) => row.clickCount > 0);
  const replied = count((row) => row.status === "replied");
  const unsubscribed = count((row) => row.status === "unsubscribed");

  return {
    recipients: total,
    pending: count((row) => row.status === "pending"),
    sent,
    delivered,
    opened,
    clicked,
    replied,
    bounced,
    unsubscribed,
    complained: count((row) => row.status === "complained"),
    failed: count((row) => row.status === "failed"),
    skipped: count((row) => row.status === "skipped"),
    totalOpens: recipients.reduce((sum, row) => sum + row.openCount, 0),
    totalClicks: recipients.reduce((sum, row) => sum + row.clickCount, 0),
    deliveryRate: rate(delivered, sent),
    openRate: rate(opened, delivered),
    clickRate: rate(clicked, delivered),
    clickToOpenRate: rate(clicked, opened),
    replyRate: rate(replied, delivered),
    bounceRate: rate(bounced, sent),
    unsubscribeRate: rate(unsubscribed, delivered),
  };
}

/** Per-country performance, for the breakdown table on the report. */
export type CountryPerformance = {
  code: string;
  sent: number;
  opened: number;
  clicked: number;
  replied: number;
  openRate: number;
  clickRate: number;
};

export function countryPerformance(recipients: BroadcastRecipient[]): CountryPerformance[] {
  const byCode = new Map<string, CountryPerformance>();

  for (const row of recipients) {
    if (!row.sentAt) continue;
    const code = row.countryCode ?? "??";
    const entry = byCode.get(code) ?? {
      code,
      sent: 0,
      opened: 0,
      clicked: 0,
      replied: 0,
      openRate: 0,
      clickRate: 0,
    };
    entry.sent += 1;
    if (row.openCount > 0) entry.opened += 1;
    if (row.clickCount > 0) entry.clicked += 1;
    if (row.status === "replied") entry.replied += 1;
    byCode.set(code, entry);
  }

  for (const entry of byCode.values()) {
    entry.openRate = rate(entry.opened, entry.sent);
    entry.clickRate = rate(entry.clicked, entry.sent);
  }

  return [...byCode.values()].sort((a, b) => b.sent - a.sent);
}

/** Which links earned the clicks. */
export type LinkPerformance = { url: string; clicks: number; uniqueClicks: number };

export function linkPerformance(clicks: BroadcastClick[]): LinkPerformance[] {
  const byUrl = new Map<string, { clicks: number; people: Set<Id> }>();

  for (const click of clicks) {
    const entry = byUrl.get(click.url) ?? { clicks: 0, people: new Set<Id>() };
    entry.clicks += 1;
    entry.people.add(click.recipientId);
    byUrl.set(click.url, entry);
  }

  return [...byUrl.entries()]
    .map(([url, entry]) => ({ url, clicks: entry.clicks, uniqueClicks: entry.people.size }))
    .sort((a, b) => b.clicks - a.clicks);
}

/**
 * Engagement bucketed by hour since the send started, for the activity chart.
 * Returns an empty array when nothing has happened yet, so the chart can say
 * so rather than drawing a flat line that looks like a failure.
 */
export type ActivityPoint = { hour: number; opens: number; clicks: number };

export function activityByHour(
  recipients: BroadcastRecipient[],
  startedAt: string | undefined,
  hours = 24,
): ActivityPoint[] {
  if (!startedAt) return [];
  const start = new Date(startedAt).getTime();
  const points: ActivityPoint[] = Array.from({ length: hours }, (_, hour) => ({
    hour,
    opens: 0,
    clicks: 0,
  }));

  const bucket = (at: string | undefined) => {
    if (!at) return -1;
    const offset = Math.floor((new Date(at).getTime() - start) / 3_600_000);
    return offset >= 0 && offset < hours ? offset : -1;
  };

  for (const row of recipients) {
    const openBucket = bucket(row.firstOpenedAt);
    if (openBucket >= 0) points[openBucket].opens += 1;
    const clickBucket = bucket(row.firstClickedAt);
    if (clickBucket >= 0) points[clickBucket].clicks += 1;
  }

  return points;
}

/** True when anything at all has been recorded, so the report can switch views. */
export function hasEngagement(stats: BroadcastStats): boolean {
  return stats.totalOpens > 0 || stats.totalClicks > 0 || stats.replied > 0;
}

/**
 * What stops this broadcast being sent, in the person's words rather than the
 * system's. An empty array means it is ready to go.
 */
export function readinessProblems(
  broadcast: Broadcast,
  recipientCount: number,
): string[] {
  const problems: string[] = [];
  if (!broadcast.name.trim()) problems.push("Give the broadcast a name.");
  if (!broadcast.subject.trim()) problems.push("Write a subject line.");
  if (!broadcast.body.trim()) problems.push("Write the message.");
  if (recipientCount === 0) problems.push("No contacts are selected to receive it.");
  if (!broadcast.fromEmail?.trim()) problems.push("Set the address this is sent from.");
  if (broadcast.status === "scheduled" && !broadcast.scheduledAt) {
    problems.push("Pick a date and time to send it.");
  }
  return problems;
}
