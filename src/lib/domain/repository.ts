/**
 * The single seam between the UI and the data store.
 *
 * Today it is backed by the in-memory seed set; in Phase 1 a Supabase-backed
 * implementation replaces `memoryRepo` and no component changes. Everything is
 * async for that reason, even though nothing here actually awaits.
 */

import * as seed from "./seed.ts";
import { supabaseConfigured } from "../supabase.ts";
import { supabaseRepo } from "./supabaseRepository.ts";
import { HUMAN_OWNED } from "./types.ts";
import type {
  Broadcast,
  BroadcastClick,
  BroadcastRecipient,
  Campaign,
  Company,
  Contact,
  ContactStatus,
  Handoff,
  Id,
  MergeCandidate,
  OutreachEvent,
  Suppression,
  Template,
} from "./types.ts";

export type ContactFilter = {
  search?: string;
  countryCodes?: string[];
  statuses?: ContactStatus[];
  verifiedOnly?: boolean;
  highPriorityOnly?: boolean;
};

export type CountrySegment = {
  code: string;
  name: string;
  companies: number;
  contacts: number;
  verified: number;
  contactable: number;
  replied: number;
};

export interface Repository {
  listCompanies(): Promise<Company[]>;
  getCompany(id: Id): Promise<Company | undefined>;
  listContacts(filter?: ContactFilter): Promise<Contact[]>;
  getContact(id: Id): Promise<Contact | undefined>;
  updateContact(id: Id, patch: Partial<Contact>): Promise<Contact | undefined>;
  /**
   * Approves contacts for sending, in bulk.
   *
   * Separate from updateContact because approving nine hundred people one
   * request at a time is nine hundred round trips, and because this is a
   * deliberate act with a name rather than an incidental field change.
   *
   * Returns how many rows it actually changed, which is not always the number
   * asked for: someone already approved, or deleted since the list on screen
   * was drawn, is not counted.
   */
  verifyContacts(ids: Id[]): Promise<number>;
  addContacts(contacts: Contact[]): Promise<void>;
  addCompanies(companies: Company[]): Promise<void>;
  listMergeCandidates(): Promise<MergeCandidate[]>;
  resolveMerge(id: Id, keepId: Id): Promise<void>;
  listCampaigns(): Promise<Campaign[]>;
  getCampaign(id: Id): Promise<Campaign | undefined>;
  saveCampaign(campaign: Campaign): Promise<void>;
  listTemplates(): Promise<Template[]>;
  getTemplate(id: Id): Promise<Template | undefined>;
  listEvents(): Promise<OutreachEvent[]>;
  addEvent(event: OutreachEvent): Promise<void>;
  listHandoffs(): Promise<Handoff[]>;
  addHandoff(handoff: Handoff): Promise<void>;
  resolveHandoff(id: Id): Promise<void>;
  listSuppressions(): Promise<Suppression[]>;
  addSuppression(suppression: Suppression): Promise<void>;
  countrySegments(): Promise<CountrySegment[]>;

  /* Bulk email. A broadcast is one message to one audience, sent once; the
     campaign methods above are for multi-step sequences. */
  listBroadcasts(): Promise<Broadcast[]>;
  getBroadcast(id: Id): Promise<Broadcast | undefined>;
  saveBroadcast(broadcast: Broadcast): Promise<void>;
  deleteBroadcast(id: Id): Promise<void>;
  listRecipients(broadcastId: Id): Promise<BroadcastRecipient[]>;
  replaceRecipients(broadcastId: Id, recipients: BroadcastRecipient[]): Promise<void>;
  updateRecipient(id: Id, patch: Partial<BroadcastRecipient>): Promise<void>;
  listClicks(broadcastId: Id): Promise<BroadcastClick[]>;
  recordClick(click: Omit<BroadcastClick, "id">): Promise<void>;
}

/* Mutable copies so the UI can actually change things during a session. */
const db = {
  companies: [...seed.companies],
  contacts: [...seed.contacts],
  mergeCandidates: [...seed.mergeCandidates],
  campaigns: [...seed.campaigns],
  templates: [...seed.templates],
  events: [...seed.events],
  handoffs: [...seed.handoffs],
  suppressions: [...seed.suppressions],
  broadcasts: [] as Broadcast[],
  recipients: [] as BroadcastRecipient[],
  clicks: [] as BroadcastClick[],
};

/* Ids for rows the in-memory store creates itself. */
let rowSeq = 0;
const newId = (prefix: string) => `${prefix}-${(rowSeq += 1)}`;

const ok = <T>(value: T): Promise<T> => Promise.resolve(value);

function matches(contact: Contact, company: Company | undefined, filter: ContactFilter): boolean {
  if (filter.countryCodes?.length && !filter.countryCodes.includes(company?.countryCode ?? "")) return false;
  if (filter.statuses?.length && !filter.statuses.includes(contact.status)) return false;
  if (filter.verifiedOnly && !contact.verified) return false;
  if (filter.highPriorityOnly && contact.rolePriority !== "high") return false;
  if (filter.search) {
    const needle = filter.search.toLowerCase();
    const haystack = [contact.name, contact.email, contact.designation, company?.name, company?.domain]
      .filter(Boolean)
      .join(" ")
      .toLowerCase();
    if (!haystack.includes(needle)) return false;
  }
  return true;
}

export const memoryRepo: Repository = {
  listCompanies: () => ok([...db.companies]),

  getCompany: (id) => ok(db.companies.find((company) => company.id === id)),

  listContacts: (filter = {}) => {
    const byId = new Map(db.companies.map((company) => [company.id, company]));
    return ok(db.contacts.filter((contact) => matches(contact, byId.get(contact.companyId), filter)));
  },

  getContact: (id) => ok(db.contacts.find((contact) => contact.id === id)),

  updateContact: (id, patch) => {
    const index = db.contacts.findIndex((contact) => contact.id === id);
    if (index === -1) return ok(undefined);
    db.contacts[index] = { ...db.contacts[index], ...patch };
    return ok(db.contacts[index]);
  },

  verifyContacts: (ids) => {
    const wanted = new Set(ids);
    let changed = 0;
    db.contacts = db.contacts.map((contact) => {
      if (!wanted.has(contact.id) || contact.verified) return contact;
      changed += 1;
      return { ...contact, verified: true };
    });
    return ok(changed);
  },

  addContacts: (contacts) => {
    /* Deduplicate on email — the cheap half of identity resolution. */
    const seen = new Set(db.contacts.map((contact) => contact.email.toLowerCase()));
    for (const contact of contacts) {
      if (!seen.has(contact.email.toLowerCase())) {
        db.contacts.push(contact);
        seen.add(contact.email.toLowerCase());
      }
    }
    return ok(undefined);
  },

  addCompanies: (companies) => {
    const seen = new Set(db.companies.map((company) => company.domain ?? company.name));
    for (const company of companies) {
      if (!seen.has(company.domain ?? company.name)) {
        db.companies.push(company);
        seen.add(company.domain ?? company.name);
      }
    }
    return ok(undefined);
  },

  listMergeCandidates: () => ok([...db.mergeCandidates]),

  resolveMerge: (id, keepId) => {
    const candidate = db.mergeCandidates.find((item) => item.id === id);
    if (candidate) {
      const dropId = candidate.contactIds.find((contactId) => contactId !== keepId);
      db.contacts = db.contacts.filter((contact) => contact.id !== dropId);
      db.mergeCandidates = db.mergeCandidates.filter((item) => item.id !== id);
    }
    return ok(undefined);
  },

  listCampaigns: () => ok([...db.campaigns]),

  getCampaign: (id) => ok(db.campaigns.find((campaign) => campaign.id === id)),

  saveCampaign: (campaign) => {
    const index = db.campaigns.findIndex((item) => item.id === campaign.id);
    if (index === -1) db.campaigns.push(campaign);
    else db.campaigns[index] = campaign;
    return ok(undefined);
  },

  listTemplates: () => ok([...db.templates]),

  getTemplate: (id) => ok(db.templates.find((template) => template.id === id)),

  listEvents: () => ok([...db.events].sort((a, b) => b.at.localeCompare(a.at))),

  addEvent: (event) => {
    db.events.push(event);
    return ok(undefined);
  },

  listHandoffs: () => ok([...db.handoffs].sort((a, b) => b.at.localeCompare(a.at))),

  addHandoff: (handoff) => {
    /* One open handoff per contact — a second reply should not queue a
       duplicate task for the sales team. */
    const existing = db.handoffs.find((item) => item.contactId === handoff.contactId && !item.resolved);
    if (existing) existing.reason = handoff.reason;
    else db.handoffs.push(handoff);
    return ok(undefined);
  },

  resolveHandoff: (id) => {
    const handoff = db.handoffs.find((item) => item.id === id);
    if (handoff) handoff.resolved = true;
    return ok(undefined);
  },

  listSuppressions: () => ok([...db.suppressions]),

  addSuppression: (suppression) => {
    db.suppressions.push(suppression);
    return ok(undefined);
  },

  countrySegments: () => {
    const byCode = new Map<string, CountrySegment>();
    const companyById = new Map(db.companies.map((company) => [company.id, company]));

    for (const company of db.companies) {
      const segment = byCode.get(company.countryCode) ?? {
        code: company.countryCode,
        name: company.country,
        companies: 0,
        contacts: 0,
        verified: 0,
        contactable: 0,
        replied: 0,
      };
      segment.companies += 1;
      byCode.set(company.countryCode, segment);
    }

    for (const contact of db.contacts) {
      const company = companyById.get(contact.companyId);
      if (!company) continue;
      const segment = byCode.get(company.countryCode);
      if (!segment) continue;
      segment.contacts += 1;
      if (contact.verified) segment.verified += 1;
      if (HUMAN_OWNED.includes(contact.status)) segment.replied += 1;
      else if (!contact.doNotContact && contact.verified) segment.contactable += 1;
    }

    return ok([...byCode.values()].sort((a, b) => b.contacts - a.contacts));
  },

  /* ------------------------------------------------------- broadcasts -- */

  listBroadcasts: () =>
    ok([...db.broadcasts].sort((a, b) => b.createdAt.localeCompare(a.createdAt))),

  getBroadcast: (id) => ok(db.broadcasts.find((item) => item.id === id)),

  saveBroadcast: (broadcast) => {
    const index = db.broadcasts.findIndex((item) => item.id === broadcast.id);
    if (index === -1) db.broadcasts.push(broadcast);
    else db.broadcasts[index] = broadcast;
    return ok(undefined);
  },

  deleteBroadcast: (id) => {
    db.broadcasts = db.broadcasts.filter((item) => item.id !== id);
    db.recipients = db.recipients.filter((item) => item.broadcastId !== id);
    db.clicks = db.clicks.filter((item) => item.broadcastId !== id);
    return ok(undefined);
  },

  listRecipients: (broadcastId) =>
    ok(db.recipients.filter((item) => item.broadcastId === broadcastId)),

  replaceRecipients: (broadcastId, recipients) => {
    /* Same guard as the Postgres implementation: once a broadcast has started,
       its recipient list is history and the engagement counters hang off it. */
    const broadcast = db.broadcasts.find((item) => item.id === broadcastId);
    if (broadcast && broadcast.status !== "draft" && broadcast.status !== "scheduled") {
      return Promise.reject(
        new Error("The audience of a broadcast that has started sending cannot be changed."),
      );
    }
    db.recipients = db.recipients.filter((item) => item.broadcastId !== broadcastId);
    db.recipients.push(...recipients.map((row) => ({ ...row })));
    return ok(undefined);
  },

  updateRecipient: (id, patch) => {
    const index = db.recipients.findIndex((item) => item.id === id);
    if (index === -1) return ok(undefined);

    const before = db.recipients[index];
    const after = { ...before, ...patch };
    db.recipients[index] = after;

    /* Mirrors the broadcast_recipients_outcome trigger: an unsubscribe or a
       complaint is a standing instruction, not a per-broadcast one. Without
       this the two stores would disagree about who may be mailed next time. */
    const became = (status: BroadcastRecipient["status"]) =>
      after.status === status && before.status !== status;

    const suppress = (reason: Suppression["reason"]) => {
      if (!db.suppressions.some((item) => item.value.toLowerCase() === after.email.toLowerCase())) {
        db.suppressions.push({
          id: newId("sup"),
          value: after.email,
          scope: "email",
          reason,
          at: new Date().toISOString(),
        });
      }
    };

    if (became("unsubscribed") || became("complained")) {
      suppress(after.status === "complained" ? "complaint" : "unsubscribe");
      const contact = db.contacts.findIndex((item) => item.id === after.contactId);
      if (contact !== -1) db.contacts[contact] = { ...db.contacts[contact], doNotContact: true };
    }
    if (became("bounced")) suppress("bounce");

    return ok(undefined);
  },

  listClicks: (broadcastId) => ok(db.clicks.filter((item) => item.broadcastId === broadcastId)),

  recordClick: (click) => {
    db.clicks.push({ ...click, id: newId("clk") });

    /* Mirrors apply_broadcast_click: a click counts as an open too, because
       image blocking means the pixel often never fires. */
    const index = db.recipients.findIndex((item) => item.id === click.recipientId);
    if (index !== -1) {
      const row = db.recipients[index];
      const terminal = ["bounced", "unsubscribed", "complained", "failed", "replied"];
      db.recipients[index] = {
        ...row,
        clickCount: row.clickCount + 1,
        firstClickedAt: row.firstClickedAt ?? click.clickedAt,
        openCount: Math.max(row.openCount, 1),
        firstOpenedAt: row.firstOpenedAt ?? click.clickedAt,
        lastOpenedAt: click.clickedAt,
        status: terminal.includes(row.status) ? row.status : "clicked",
      };
    }

    return ok(undefined);
  },
};

/**
 * Which store the app reads from.
 *
 * With a project configured, everything goes to Postgres. Without one the app
 * still runs on seed data, so the UI can be developed and demonstrated with no
 * backend at all. The screens cannot tell the difference.
 */
export const repo: Repository = supabaseConfigured ? supabaseRepo : memoryRepo;
