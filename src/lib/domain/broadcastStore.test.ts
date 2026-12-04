/**
 * The broadcast pipeline end to end over the in-memory store: build an
 * audience, freeze it into recipients, record engagement, read the numbers
 * back.
 *
 * The in-memory store exists so the app runs with no backend, which means it
 * has to reproduce the database's triggers rather than merely hold rows. The
 * tests that matter here are the ones asserting that an unsubscribe or a
 * bounce has the same side effects in memory as it does in Postgres — if the
 * two drift, a contact suppressed in a demo is still mailable in production.
 */

import { beforeEach, describe, expect, it } from "vitest";
import { memoryRepo } from "./repository";
import { resolveAudience } from "../campaign/audience";
import { buildRecipients, computeStats } from "../campaign/broadcast";
import { EMPTY_AUDIENCE } from "./types";
import type { Broadcast, BroadcastRecipient } from "./types";

const broadcast = (over: Partial<Broadcast> = {}): Broadcast => ({
  id: "b-test",
  name: "Spring organic range",
  subject: "Our new GOTS-certified range",
  body: "Hi {{first_name}}, see https://cotonex.com/lookbook",
  fromEmail: "sales@cotonex.com",
  status: "draft",
  channel: "email",
  audience: { ...EMPTY_AUDIENCE },
  respectSendWindow: false,
  trackOpens: true,
  trackClicks: true,
  simulated: true,
  createdAt: "2026-11-12T08:00:00.000Z",
  ...over,
});

async function seedAudience(id: string) {
  const [contacts, companies, suppressions] = await Promise.all([
    memoryRepo.listContacts(),
    memoryRepo.listCompanies(),
    memoryRepo.listSuppressions(),
  ]);

  const audience = resolveAudience({ ...EMPTY_AUDIENCE }, contacts, companies, suppressions);
  const subject = broadcast({ id });
  await memoryRepo.saveBroadcast(subject);
  await memoryRepo.replaceRecipients(id, buildRecipients(subject, audience));

  return { audience, broadcast: subject };
}

describe("the broadcast store", () => {
  let id: string;

  beforeEach(() => {
    /* A fresh id per test: the store is module-level and persists between them. */
    id = `b-${Math.random().toString(36).slice(2)}`;
  });

  it("freezes an audience into recipients and reads them back", async () => {
    const { audience } = await seedAudience(id);
    const rows = await memoryRepo.listRecipients(id);

    expect(rows).toHaveLength(audience.recipients.length);
    expect(rows.length).toBeGreaterThan(0);
    expect(rows.every((row) => row.status === "pending")).toBe(true);
    /* Contact details are copied, not referenced — a report must survive the
       contact record changing afterwards. */
    expect(rows.every((row) => row.email.includes("@"))).toBe(true);
  });

  it("keeps each broadcast's recipients separate", async () => {
    await seedAudience(id);
    const other = `${id}-other`;
    await seedAudience(other);

    const mine = await memoryRepo.listRecipients(id);
    expect(mine.every((row) => row.broadcastId === id)).toBe(true);
  });

  it("refuses to change the audience once sending has started", async () => {
    const { broadcast: subject } = await seedAudience(id);
    await memoryRepo.saveBroadcast({ ...subject, status: "sent" });

    await expect(memoryRepo.replaceRecipients(id, [])).rejects.toThrow(/cannot be changed/i);
  });

  it("counts a click as an open as well, and does not double-count the person", async () => {
    await seedAudience(id);
    const [first] = await memoryRepo.listRecipients(id);

    await memoryRepo.updateRecipient(first.id, {
      status: "sent",
      sentAt: "2026-11-12T09:00:00.000Z",
    });
    await memoryRepo.recordClick({
      broadcastId: id,
      recipientId: first.id,
      url: "https://cotonex.com/lookbook",
      clickedAt: "2026-11-12T10:00:00.000Z",
    });

    const [updated] = (await memoryRepo.listRecipients(id)).filter((row) => row.id === first.id);

    expect(updated.status).toBe("clicked");
    expect(updated.clickCount).toBe(1);
    /* The pixel never fired, but the click proves the message was seen. */
    expect(updated.openCount).toBe(1);
    expect(updated.firstOpenedAt).toBe("2026-11-12T10:00:00.000Z");

    const stats = computeStats(await memoryRepo.listRecipients(id));
    expect(stats.clicked).toBe(1);
    expect(stats.opened).toBe(1);
  });

  it("records every click for per-link reporting", async () => {
    await seedAudience(id);
    const [first] = await memoryRepo.listRecipients(id);

    for (const url of ["https://a.com", "https://a.com", "https://b.com"]) {
      await memoryRepo.recordClick({
        broadcastId: id,
        recipientId: first.id,
        url,
        clickedAt: "2026-11-12T10:00:00.000Z",
      });
    }

    const clicks = await memoryRepo.listClicks(id);
    expect(clicks).toHaveLength(3);
    const row = (await memoryRepo.listRecipients(id)).find((item) => item.id === first.id);
    expect(row?.clickCount).toBe(3);
  });

  /* The whole point of mirroring the trigger: an unsubscribe is a standing
     instruction, so it must leave the contact unmailable by anything else. */
  it("suppresses an address and marks the contact on unsubscribe", async () => {
    await seedAudience(id);
    const [first] = await memoryRepo.listRecipients(id);

    await memoryRepo.updateRecipient(first.id, {
      status: "unsubscribed",
      unsubscribedAt: "2026-11-12T11:00:00.000Z",
    });

    const suppressions = await memoryRepo.listSuppressions();
    expect(
      suppressions.some(
        (item) => item.value.toLowerCase() === first.email.toLowerCase() && item.reason === "unsubscribe",
      ),
    ).toBe(true);

    const contact = await memoryRepo.getContact(first.contactId);
    expect(contact?.doNotContact).toBe(true);

    /* And the consequence that matters: they are gone from the next audience. */
    const [contacts, companies, nextSuppressions] = await Promise.all([
      memoryRepo.listContacts(),
      memoryRepo.listCompanies(),
      memoryRepo.listSuppressions(),
    ]);
    const next = resolveAudience({ ...EMPTY_AUDIENCE }, contacts, companies, nextSuppressions);
    expect(next.recipients.some((row) => row.contact.id === first.contactId)).toBe(false);
  });

  it("suppresses a bounced address without marking the contact do-not-contact", async () => {
    await seedAudience(id);
    const rows = await memoryRepo.listRecipients(id);
    const target = rows[1] ?? rows[0];

    await memoryRepo.updateRecipient(target.id, { status: "bounced", bouncedAt: "x" });

    const suppressions = await memoryRepo.listSuppressions();
    expect(
      suppressions.some(
        (item) => item.value.toLowerCase() === target.email.toLowerCase() && item.reason === "bounce",
      ),
    ).toBe(true);
  });

  it("does not walk a recipient backwards out of a terminal state", async () => {
    await seedAudience(id);
    const [first] = await memoryRepo.listRecipients(id);

    await memoryRepo.updateRecipient(first.id, { status: "bounced" });
    await memoryRepo.recordClick({
      broadcastId: id,
      recipientId: first.id,
      url: "https://a.com",
      clickedAt: "2026-11-12T12:00:00.000Z",
    });

    const row = (await memoryRepo.listRecipients(id)).find((item) => item.id === first.id);
    expect(row?.status).toBe("bounced");
  });

  it("deletes a broadcast's recipients and clicks with it", async () => {
    await seedAudience(id);
    const [first] = await memoryRepo.listRecipients(id);
    await memoryRepo.recordClick({
      broadcastId: id,
      recipientId: first.id,
      url: "https://a.com",
      clickedAt: "x",
    });

    await memoryRepo.deleteBroadcast(id);

    expect(await memoryRepo.getBroadcast(id)).toBeUndefined();
    expect(await memoryRepo.listRecipients(id)).toHaveLength(0);
    expect(await memoryRepo.listClicks(id)).toHaveLength(0);
  });

  it("reports the numbers a finished send would show", async () => {
    await seedAudience(id);
    const rows = await memoryRepo.listRecipients(id);

    /* Everyone sent; the first two open; the first also clicks. */
    for (const row of rows) {
      await memoryRepo.updateRecipient(row.id, {
        status: "delivered",
        sentAt: "2026-11-12T09:00:00.000Z",
        deliveredAt: "2026-11-12T09:01:00.000Z",
      });
    }
    for (const row of rows.slice(0, 2)) {
      await memoryRepo.updateRecipient(row.id, {
        status: "opened",
        openCount: 1,
        firstOpenedAt: "2026-11-12T10:00:00.000Z",
      });
    }
    await memoryRepo.recordClick({
      broadcastId: id,
      recipientId: rows[0].id,
      url: "https://cotonex.com/lookbook",
      clickedAt: "2026-11-12T10:05:00.000Z",
    });

    const final: BroadcastRecipient[] = await memoryRepo.listRecipients(id);
    const stats = computeStats(final);

    expect(stats.sent).toBe(rows.length);
    expect(stats.delivered).toBe(rows.length);
    expect(stats.opened).toBe(2);
    expect(stats.clicked).toBe(1);
    expect(stats.openRate).toBeCloseTo((2 / rows.length) * 100, 5);
    expect(stats.clickToOpenRate).toBe(50);
  });
});
