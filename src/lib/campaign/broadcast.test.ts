import { describe, expect, it } from "vitest";
import {
  computeStats,
  countryPerformance,
  extractLinks,
  fillTags,
  linkPerformance,
  mergeValues,
  readinessProblems,
  renderMessage,
  unknownTags,
} from "./broadcast";
import { EMPTY_AUDIENCE } from "../domain/types";
import type { Broadcast, BroadcastRecipient, Company, Contact } from "../domain/types";

const contact = (over: Partial<Contact> = {}): Contact => ({
  id: "c-1",
  companyId: "co-1",
  name: "Aylin Demir",
  email: "aylin@demirtekstil.com",
  designation: "Head of Sourcing",
  rolePriority: "high",
  preferredLanguage: "en",
  status: "never_contacted",
  sequencePosition: {},
  verified: true,
  sources: [],
  doNotContact: false,
  callConsent: false,
  createdAt: "2026-01-01T00:00:00.000Z",
  ...over,
});

const company: Company = {
  id: "co-1",
  name: "Demir Tekstil",
  countryCode: "TR",
  country: "Turkey",
  verified: true,
  sources: [],
  createdAt: "2026-01-01T00:00:00.000Z",
};

const recipient = (over: Partial<BroadcastRecipient> = {}): BroadcastRecipient => ({
  id: "r-1",
  broadcastId: "b-1",
  contactId: "c-1",
  email: "aylin@demirtekstil.com",
  status: "sent",
  openCount: 0,
  clickCount: 0,
  ...over,
});

describe("merge fields", () => {
  it("fills the tags a message uses", () => {
    const rendered = renderMessage(
      { subject: "{{company_name}} — our new organic range", body: "Hi {{first_name}},", preheader: undefined },
      contact(),
      company,
    );

    expect(rendered.subject).toBe("Demir Tekstil — our new organic range");
    expect(rendered.body).toBe("Hi Aylin,");
  });

  /* A buyer list built from mailbox history is full of shared inboxes with no
     person's name attached, so the no-name path is the common one, not the
     edge case. "Hi ," must never reach a buyer. */
  it("falls back to a sendable phrase when a contact has no name", () => {
    const values = mergeValues(contact({ name: undefined }), undefined);

    expect(values.first_name).toBe("there");
    expect(values.company_name).toBe("your team");
    expect(fillTags("Hi {{first_name}},", values)).toBe("Hi there,");
  });

  it("tolerates whitespace inside a tag", () => {
    expect(fillTags("Hi {{ first_name }},", { first_name: "Aylin" })).toBe("Hi Aylin,");
  });

  it("leaves a tag nothing can fill exactly as written, and reports it", () => {
    const message = { subject: "Hello {{nickname}}", body: "Body" };

    expect(fillTags(message.subject, mergeValues(contact(), company))).toBe("Hello {{nickname}}");
    expect(unknownTags(message)).toEqual(["nickname"]);
  });
});

describe("extractLinks", () => {
  it("finds the links in a message and strips trailing punctuation", () => {
    const links = extractLinks("See https://cotonex.com/lookbook. Also https://cotonex.com/certs");

    expect(links).toEqual(["https://cotonex.com/lookbook", "https://cotonex.com/certs"]);
  });

  it("returns each link once", () => {
    expect(extractLinks("https://a.com and https://a.com")).toEqual(["https://a.com"]);
  });
});

describe("computeStats", () => {
  it("counts a straightforward send", () => {
    const stats = computeStats([
      recipient({ id: "r-1", sentAt: "2026-11-12T09:00:00.000Z", openCount: 2, clickCount: 1 }),
      recipient({ id: "r-2", sentAt: "2026-11-12T09:00:00.000Z", openCount: 1 }),
      recipient({ id: "r-3", sentAt: "2026-11-12T09:00:00.000Z" }),
      recipient({ id: "r-4", status: "pending" }),
    ]);

    expect(stats.recipients).toBe(4);
    expect(stats.sent).toBe(3);
    expect(stats.pending).toBe(1);
    expect(stats.opened).toBe(2);
    expect(stats.clicked).toBe(1);
    expect(stats.totalOpens).toBe(3);
    expect(stats.openRate).toBeCloseTo(66.67, 1);
    expect(stats.clickToOpenRate).toBe(50);
  });

  /* A bounced address never had the chance to open anything. Counting it in
     the denominator understates every send, and means these numbers cannot be
     compared with the ones the provider reports. */
  it("measures engagement against delivered, not sent", () => {
    const stats = computeStats([
      recipient({ id: "r-1", sentAt: "2026-11-12T09:00:00.000Z", openCount: 1 }),
      recipient({ id: "r-2", sentAt: "2026-11-12T09:00:00.000Z", status: "bounced" }),
    ]);

    expect(stats.sent).toBe(2);
    expect(stats.bounced).toBe(1);
    expect(stats.delivered).toBe(1);
    expect(stats.openRate).toBe(100);
    expect(stats.bounceRate).toBe(50);
  });

  it("reports zero rather than dividing by zero on an empty send", () => {
    const stats = computeStats([]);

    expect(stats.openRate).toBe(0);
    expect(stats.clickRate).toBe(0);
    expect(stats.deliveryRate).toBe(0);
  });

  it("prefers an explicit delivery confirmation over the inferred one", () => {
    const stats = computeStats([
      recipient({ id: "r-1", sentAt: "2026-11-12T09:00:00.000Z", deliveredAt: "2026-11-12T09:01:00.000Z" }),
      recipient({ id: "r-2", sentAt: "2026-11-12T09:00:00.000Z", deliveredAt: "2026-11-12T09:01:00.000Z" }),
    ]);

    expect(stats.delivered).toBe(2);
    expect(stats.deliveryRate).toBe(100);
  });
});

describe("countryPerformance", () => {
  it("ranks regions by volume and gives each its own rates", () => {
    const rows = countryPerformance([
      recipient({ id: "r-1", countryCode: "TR", sentAt: "x", openCount: 1 }),
      recipient({ id: "r-2", countryCode: "TR", sentAt: "x" }),
      recipient({ id: "r-3", countryCode: "IT", sentAt: "x", openCount: 1, clickCount: 2 }),
      /* Not sent, so it must not count against Italy's open rate. */
      recipient({ id: "r-4", countryCode: "IT", status: "pending" }),
    ]);

    expect(rows.map((row) => row.code)).toEqual(["TR", "IT"]);
    expect(rows[0].openRate).toBe(50);
    expect(rows[1].sent).toBe(1);
    expect(rows[1].clickRate).toBe(100);
  });
});

describe("linkPerformance", () => {
  it("separates total clicks from the number of people who clicked", () => {
    const rows = linkPerformance([
      { id: "k-1", broadcastId: "b-1", recipientId: "r-1", url: "https://a.com", clickedAt: "x" },
      { id: "k-2", broadcastId: "b-1", recipientId: "r-1", url: "https://a.com", clickedAt: "y" },
      { id: "k-3", broadcastId: "b-1", recipientId: "r-2", url: "https://b.com", clickedAt: "z" },
    ]);

    expect(rows[0]).toEqual({ url: "https://a.com", clicks: 2, uniqueClicks: 1 });
    expect(rows[1]).toEqual({ url: "https://b.com", clicks: 1, uniqueClicks: 1 });
  });
});

describe("readinessProblems", () => {
  const draft: Broadcast = {
    id: "b-1",
    name: "Spring organic range",
    subject: "Our new organic range",
    body: "Hello",
    fromEmail: "sales@cotonex.com",
    status: "draft",
    channel: "email",
    audience: EMPTY_AUDIENCE,
    respectSendWindow: true,
    trackOpens: true,
    trackClicks: true,
    simulated: false,
    createdAt: "2026-11-12T00:00:00.000Z",
  };

  it("passes a complete broadcast with an audience", () => {
    expect(readinessProblems(draft, 12)).toEqual([]);
  });

  it("refuses a send with nobody in it", () => {
    expect(readinessProblems(draft, 0)).toContain("No contacts are selected to receive it.");
  });

  it("names every missing piece at once rather than one at a time", () => {
    const problems = readinessProblems(
      { ...draft, name: "", subject: "", body: "", fromEmail: undefined },
      0,
    );

    expect(problems).toHaveLength(5);
  });

  it("requires a time on a scheduled send", () => {
    const problems = readinessProblems({ ...draft, status: "scheduled" }, 5);

    expect(problems).toContain("Pick a date and time to send it.");
  });
});
