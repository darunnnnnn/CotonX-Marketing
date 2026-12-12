/**
 * The domain model. These types are the schema design — the Phase 1 Postgres
 * migration is generated from them, so changes here are schema changes.
 *
 * Deliberately channel-agnostic: campaigns, steps and events carry a `channel`
 * so WhatsApp and voice reuse the engine instead of forking it.
 */

import type { SourceId } from "../enrichment/types.ts";

export type Id = string;

/* ---------------------------------------------------------------- buyers -- */

export type Company = {
  id: Id;
  name: string;
  domain?: string;
  website?: string;
  countryCode: string;
  country: string;
  city?: string;
  industry?: string;
  employeeCount?: number;
  verified: boolean;
  sources: SourceId[];
  createdAt: string;
};

/** The nine statuses of requirement §3, derived rather than hand-set. */
export type ContactStatus =
  | "never_contacted"
  | "introduction_sent"
  | "conversation_started"
  | "buyer_replied"
  | "waiting_for_buyer"
  | "no_reply"
  | "follow_up_required"
  | "enquiry_received"
  | "active_lead";

export const STATUS_LABELS: Record<ContactStatus, string> = {
  never_contacted: "Never contacted",
  introduction_sent: "Introduction sent",
  conversation_started: "Conversation started",
  buyer_replied: "Buyer replied",
  waiting_for_buyer: "Waiting for buyer",
  no_reply: "No reply",
  follow_up_required: "Follow-up required",
  enquiry_received: "Enquiry received",
  active_lead: "Active lead",
};

/** Statuses that mean a human owns the relationship — campaigns must not touch these. */
export const HUMAN_OWNED: ContactStatus[] = ["buyer_replied", "enquiry_received", "active_lead"];

export type RolePriority = "high" | "medium" | "low";

export type Contact = {
  id: Id;
  companyId: Id;
  name?: string;
  email: string;
  phone?: string;
  designation?: string;
  roleCategory?: string;
  rolePriority: RolePriority;
  linkedin?: string;
  preferredLanguage: string;
  status: ContactStatus;
  lastTouchAt?: string;
  lastReplyAt?: string;
  /** Where in a sequence this contact sits — requirement §16. */
  sequencePosition: Record<Id, number>;
  verified: boolean;
  sources: SourceId[];
  doNotContact: boolean;
  callConsent: boolean;
  createdAt: string;
};

export type MergeCandidate = {
  id: Id;
  reason: string;
  score: number;
  contactIds: [Id, Id];
};

/* ------------------------------------------------------------- campaigns -- */

export type Channel = "email" | "whatsapp" | "sms" | "voice";

export type CampaignKind = "introduction" | "category" | "collection" | "proof" | "follow_up" | "event";

export const CAMPAIGN_KIND_LABELS: Record<CampaignKind, string> = {
  introduction: "Introduction",
  category: "Category",
  collection: "Collection",
  proof: "Capability proof",
  follow_up: "Follow-up",
  event: "Fair / event",
};

export type CampaignStatus = "draft" | "pending_approval" | "approved" | "scheduled" | "running" | "paused" | "done";

export type SequenceStep = {
  id: Id;
  order: number;
  channel: Channel;
  kind: CampaignKind;
  templateId: Id;
  /** Days to wait after the previous step before this one may send. */
  delayDays: number;
};

export type Campaign = {
  id: Id;
  name: string;
  kind: CampaignKind;
  channel: Channel;
  status: CampaignStatus;
  countryCodes: string[];
  /** Only contacts in these statuses are eligible. */
  targetStatuses: ContactStatus[];
  steps: SequenceStep[];
  approvedBy?: string;
  approvedAt?: string;
  scheduledFrom?: string;
  createdAt: string;
};

export type Template = {
  id: Id;
  name: string;
  kind: CampaignKind;
  channel: Channel;
  language: string;
  subject: string;
  body: string;
  attachments: string[];
};

/* -------------------------------------------------------------- outreach -- */

export type OutreachEventType =
  | "queued"
  | "sent"
  | "delivered"
  | "opened"
  | "clicked"
  | "replied"
  | "bounced"
  | "complained"
  | "unsubscribed"
  | "stopped";

export type OutreachEvent = {
  id: Id;
  contactId: Id;
  campaignId?: Id;
  stepId?: Id;
  channel: Channel;
  type: OutreachEventType;
  at: string;
  detail?: string;
};

export type QueueItem = {
  id: Id;
  contactId: Id;
  campaignId: Id;
  stepId: Id;
  channel: Channel;
  /** Local time in the buyer's country that this is aimed at. */
  localSendAt: string;
  sendAtUtc: string;
  status: "queued" | "held" | "sent" | "cancelled";
  heldReason?: string;
};

export type Handoff = {
  id: Id;
  contactId: Id;
  campaignId?: Id;
  reason: string;
  at: string;
  resolved: boolean;
};

export type Suppression = {
  id: Id;
  value: string;
  scope: "email" | "domain";
  reason: "unsubscribe" | "bounce" | "complaint" | "manual" | "human_owned";
  at: string;
};

/* ------------------------------------------------------------ broadcasts -- */

/**
 * A broadcast is one message to one audience, sent once — the shape of
 * outreach a newsletter tool gives you. Campaigns above are the other shape:
 * a sequence each contact walks through at their own pace. Both go through
 * the same guardrails (suppression, do-not-contact, reply-stop); only the
 * scheduling differs.
 */
export type BroadcastStatus = "draft" | "scheduled" | "sending" | "sent" | "paused" | "cancelled";

export const BROADCAST_STATUS_LABELS: Record<BroadcastStatus, string> = {
  draft: "Draft",
  scheduled: "Scheduled",
  sending: "Sending",
  sent: "Sent",
  paused: "Paused",
  cancelled: "Cancelled",
};

/**
 * How an audience is described. Stored with the broadcast so the same
 * selection can be recalculated later and the report can say who was targeted.
 *
 * `includeIds` / `excludeIds` are the manual overrides on top of the filter —
 * ticking and unticking rows in the audience table. A filter alone is not
 * enough, because the person building the send almost always wants to drop
 * two or three names by hand.
 */
export type AudienceFilter = {
  search?: string;
  countryCodes: string[];
  statuses: ContactStatus[];
  rolePriorities: RolePriority[];
  industries: string[];
  verifiedOnly: boolean;
  buyingRolesOnly: boolean;
  /** Contacts not touched in this many days. Undefined means no limit. */
  notContactedInDays?: number;
  /** Explicitly ticked contacts, when the person edited the selection. */
  includeIds?: Id[];
  /** Explicitly unticked contacts. These always win over everything else. */
  excludeIds?: Id[];
};

/**
 * Where a new audience starts.
 *
 * `verifiedOnly` is false, which looks like the laxer default and is the
 * safer one. An unapproved contact cannot be mailed either way —
 * contactability is checked separately and blocks them. The difference is
 * only whether they are *visible*: with this on they are filtered out before
 * the block is reached, so a database where nobody is approved yet shows "0
 * will receive this" and no reason at all. With it off they appear greyed
 * out, labelled "not verified yet", and can be approved on the spot.
 *
 * Which is the module's own rule: a contact who is blocked should say so
 * rather than silently vanish, or the count on screen never reconciles with
 * the count in the database and the person building the send stops trusting
 * the tool.
 */
export const EMPTY_AUDIENCE: AudienceFilter = {
  countryCodes: [],
  statuses: [],
  rolePriorities: [],
  industries: [],
  verifiedOnly: false,
  buyingRolesOnly: false,
};

/**
 * The two routes out of the building, chosen per broadcast.
 *
 * Not a global setting, because the right answer depends on the audience.
 * `gmail` sends as a real cotonex.com mailbox through the service account's
 * domain-wide delegation — best for people who already know us, since the
 * message comes from the address they have always replied to. `resend` sends
 * through a verified subdomain over an API — best for volume, and it keeps a
 * spam complaint away from the domain the business runs its live mail on.
 */
export type SendProvider = "resend" | "gmail";

export const SEND_PROVIDER_LABELS: Record<SendProvider, string> = {
  resend: "Resend (sending subdomain)",
  gmail: "Gmail (one of our mailboxes)",
};

export type Broadcast = {
  id: Id;
  name: string;
  subject: string;
  preheader?: string;
  /**
   * The text/plain part. On a designed broadcast it is generated from the
   * blocks on every save, so it is never out of step with what was built.
   */
  body: string;
  /**
   * The block document, when this was built in the designer. Absent means a
   * plain-text letter, which is still a first-class way to send.
   *
   * Typed loosely here on purpose: domain/types.ts is the schema and must not
   * depend on the email renderer. The editor and the renderer narrow it.
   */
  design?: unknown;
  fromName?: string;
  fromEmail?: string;
  replyTo?: string;
  status: BroadcastStatus;
  channel: Channel;
  /** How it is sent. Undefined on a draft nobody has decided about yet. */
  provider?: SendProvider;
  /** The mailbox a Gmail send goes out as. Ignored by Resend. */
  sendingMailbox?: string;
  audience: AudienceFilter;
  /** Spread the send across each country's working hours instead of all at once. */
  respectSendWindow: boolean;
  trackOpens: boolean;
  trackClicks: boolean;
  scheduledAt?: string;
  startedAt?: string;
  completedAt?: string;
  /** Set when no provider was configured, so the report never claims real delivery. */
  simulated: boolean;
  createdAt: string;
};

export type RecipientStatus =
  | "pending"
  | "sent"
  | "delivered"
  | "opened"
  | "clicked"
  | "replied"
  | "bounced"
  | "unsubscribed"
  | "complained"
  | "failed"
  | "skipped";

export const RECIPIENT_STATUS_LABELS: Record<RecipientStatus, string> = {
  pending: "Queued",
  sent: "Sent",
  delivered: "Delivered",
  opened: "Opened",
  clicked: "Clicked",
  replied: "Replied",
  bounced: "Bounced",
  unsubscribed: "Unsubscribed",
  complained: "Marked as spam",
  failed: "Failed",
  skipped: "Skipped",
};

export type BroadcastRecipient = {
  id: Id;
  broadcastId: Id;
  contactId: Id;
  /* Denormalised: a sent email is a historical fact and must still read
     correctly after the contact record changes. */
  email: string;
  contactName?: string;
  companyName?: string;
  countryCode?: string;
  status: RecipientStatus;
  sendAtUtc?: string;
  sentAt?: string;
  deliveredAt?: string;
  firstOpenedAt?: string;
  lastOpenedAt?: string;
  firstClickedAt?: string;
  unsubscribedAt?: string;
  bouncedAt?: string;
  openCount: number;
  clickCount: number;
  skipReason?: string;
  error?: string;
  providerMessageId?: string;
};

export type BroadcastClick = {
  id: Id;
  broadcastId: Id;
  recipientId: Id;
  url: string;
  clickedAt: string;
};
