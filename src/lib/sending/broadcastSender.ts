/**
 * Sending a broadcast.
 *
 * The one place that turns recipient rows into actual provider calls. It owns
 * no rules of its own: eligibility was decided by the audience engine, the
 * message was rendered by the broadcast engine, and delivery is the provider's
 * problem. What happens here is bookkeeping — and getting the bookkeeping
 * right is why it is not inlined into a component.
 *
 * Nothing here pretends. With no provider configured the send is marked
 * `simulated` on the broadcast and every screen says so, because a report that
 * shows invented delivery numbers as real ones is worse than no report.
 */

import { repo } from "../domain/repository";
import { loadMarketingIntelligence } from "../marketing/audienceSource";
import { composeMessage } from "./compose";
import { activeProvider } from "./provider";
import type {
  Broadcast,
  BroadcastRecipient,
  Company,
  Contact,
  Id,
  OutreachEvent,
} from "../domain/types";

export type SendProgress = {
  total: number;
  attempted: number;
  sent: number;
  failed: number;
  /** The address currently in flight, for the progress line. */
  current?: string;
};

export type SendOutcome = {
  sent: number;
  failed: number;
  simulated: boolean;
};

let eventSeq = 0;
const eventId = () => `evt-b-${Date.now().toString(36)}-${(eventSeq += 1)}`;

/**
 * Walks the pending recipients and sends to each.
 *
 * Sequential rather than parallel, deliberately. Every provider rate-limits,
 * and a burst of five thousand concurrent requests gets an IP throttled or
 * blocked — which costs far more than the minute saved. `onProgress` keeps the
 * UI honest while it runs.
 */
export async function sendBroadcast(
  broadcast: Broadcast,
  contacts: Contact[],
  companies: Company[],
  onProgress?: (progress: SendProgress) => void,
): Promise<SendOutcome> {
  const simulated = !activeProvider.configured();
  const contactById = new Map(contacts.map((item) => [item.id, item]));
  const companyById = new Map(companies.map((item) => [item.id, item]));

  const recipients = await repo.listRecipients(broadcast.id);
  const pending = recipients.filter((row) => row.status === "pending");

  /* What the scan learned about these buyers — stage, interests, samples,
     quotations, orders — fetched once for the whole run rather than per
     message. Without it every field outside the six on the contact record
     would fall back, and a message written against a real buyer in the
     composer would arrive hollowed out. */
  const intelligence = await loadMarketingIntelligence(pending.map((row) => row.email));

  const progress: SendProgress = {
    total: pending.length,
    attempted: 0,
    sent: 0,
    failed: 0,
  };

  await repo.saveBroadcast({
    ...broadcast,
    status: "sending",
    simulated,
    startedAt: broadcast.startedAt ?? new Date().toISOString(),
  });

  for (const recipient of pending) {
    const contact = contactById.get(recipient.contactId);
    progress.attempted += 1;
    progress.current = recipient.email;

    if (!contact) {
      /* The contact was deleted between building the audience and sending.
         Failing this one row is right; aborting the whole send is not. */
      await repo.updateRecipient(recipient.id, {
        status: "failed",
        error: "Contact no longer exists",
      });
      progress.failed += 1;
      onProgress?.({ ...progress });
      continue;
    }

    const company = companyById.get(contact.companyId);
    const known = intelligence.get(recipient.email.toLowerCase());

    /* Absolute, and checked here as well as in the audience: an audience is
       resolved when the send is built and a buyer can ask to be removed
       between then and the message leaving. */
    if (known?.optedOut) {
      await repo.updateRecipient(recipient.id, {
        status: "skipped",
        skipReason: "Asked us in writing to stop",
      });
      onProgress?.({ ...progress });
      continue;
    }

    const message = composeMessage({
      broadcast,
      contact,
      company,
      intelligence: known,
      senderName: broadcast.fromName ?? "Cotonex",
      senderAddress: broadcast.fromEmail ?? "",
    });

    const result = await activeProvider.send({
      to: recipient.email,
      toName: recipient.contactName,
      subject: message.subject,
      body: message.text,
      html: message.html,
      attachments: [],
      channel: broadcast.channel,
      /* stepId is empty: a broadcast has no sequence step. The field stays in
         the shape so webhooks can be matched the same way for both. */
      metadata: { contactId: contact.id, campaignId: broadcast.id, stepId: "" },
    });

    const at = new Date().toISOString();

    if (result.ok) {
      await repo.updateRecipient(recipient.id, {
        status: "sent",
        sentAt: at,
        providerMessageId: result.providerMessageId,
      });
      progress.sent += 1;

      /* The contact record has to move too, or the next audience built from
         "not contacted in 30 days" would include everyone again tomorrow. */
      await repo.updateContact(contact.id, {
        lastTouchAt: at,
        status: contact.status === "never_contacted" ? "introduction_sent" : contact.status,
      });

      await repo.addEvent(broadcastEvent(contact.id, "sent", at, broadcast.name));
    } else {
      await repo.updateRecipient(recipient.id, { status: "failed", error: result.error });
      progress.failed += 1;
    }

    onProgress?.({ ...progress });
  }

  await repo.saveBroadcast({
    ...broadcast,
    status: "sent",
    simulated,
    startedAt: broadcast.startedAt ?? new Date().toISOString(),
    completedAt: new Date().toISOString(),
  });

  return { sent: progress.sent, failed: progress.failed, simulated };
}

function broadcastEvent(
  contactId: Id,
  type: OutreachEvent["type"],
  at: string,
  detail: string,
): OutreachEvent {
  return {
    id: eventId(),
    contactId,
    /* Not campaignId: a broadcast is not a campaign row, and pointing at one
       would break the foreign key. The name carries the context instead. */
    campaignId: undefined,
    channel: "email",
    type,
    at,
    detail: `Broadcast: ${detail}`,
  };
}

/* ------------------------------------------------------ webhook intake -- */

export type EngagementEvent = {
  providerMessageId: string;
  type: "delivered" | "opened" | "clicked" | "bounced" | "unsubscribed" | "complained";
  at: string;
  url?: string;
};

/**
 * Applies one provider webhook to a recipient.
 *
 * Exported so an Edge Function can call exactly the same code the UI does
 * rather than a second, subtly different copy. Unknown message ids are ignored
 * rather than throwing: providers replay webhooks, including for sends that
 * were since deleted.
 */
export async function applyEngagement(
  broadcastId: Id,
  event: EngagementEvent,
): Promise<boolean> {
  const recipients = await repo.listRecipients(broadcastId);
  const recipient = recipients.find((row) => row.providerMessageId === event.providerMessageId);
  if (!recipient) return false;

  switch (event.type) {
    case "delivered":
      await repo.updateRecipient(recipient.id, {
        status: strongest(recipient, "delivered"),
        deliveredAt: event.at,
      });
      return true;

    case "opened":
      await repo.updateRecipient(recipient.id, {
        status: strongest(recipient, "opened"),
        openCount: recipient.openCount + 1,
        firstOpenedAt: recipient.firstOpenedAt ?? event.at,
        lastOpenedAt: event.at,
      });
      return true;

    case "clicked":
      /* The click row drives the counters, through the same trigger the
         database uses, so clicks are counted in exactly one place. */
      await repo.recordClick({
        broadcastId,
        recipientId: recipient.id,
        url: event.url ?? "",
        clickedAt: event.at,
      });
      return true;

    case "bounced":
      await repo.updateRecipient(recipient.id, { status: "bounced", bouncedAt: event.at });
      return true;

    case "unsubscribed":
      await repo.updateRecipient(recipient.id, {
        status: "unsubscribed",
        unsubscribedAt: event.at,
      });
      return true;

    case "complained":
      await repo.updateRecipient(recipient.id, { status: "complained" });
      return true;
  }
}

/** Never walks a recipient backwards: a click outranks an open outranks a send. */
const RANK: Record<BroadcastRecipient["status"], number> = {
  pending: 0,
  skipped: 0,
  sent: 1,
  delivered: 2,
  opened: 3,
  clicked: 4,
  replied: 5,
  bounced: 6,
  unsubscribed: 6,
  complained: 6,
  failed: 6,
};

function strongest(
  recipient: BroadcastRecipient,
  candidate: BroadcastRecipient["status"],
): BroadcastRecipient["status"] {
  return RANK[candidate] > RANK[recipient.status] ? candidate : recipient.status;
}
