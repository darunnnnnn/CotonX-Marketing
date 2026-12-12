/**
 * One broadcast plus one recipient, into one message.
 *
 * Both send routes call this — the in-browser sender and the Edge Function
 * worker — so a designed email cannot go out one way and a plain one the
 * other. Before this existed each route assembled its own message, which is
 * how the Edge Function came to send the fallback text for every merge field
 * while the browser filled them.
 *
 * Pure, and therefore the same code the composer previews with.
 */

import { fillTags } from "../campaign/broadcast";
import { resolveFields } from "../campaign/mergeFields";
import type {
  MergeCompany,
  MergeContact,
  MergeIntelligence,
} from "../campaign/mergeFields";
import { asDocument } from "../email/blocks";
import { renderDocument } from "../email/render";
import { buildOutgoing } from "./message";
import type { OutgoingMessage, TrackingConfig } from "./message";

export type ComposeInput = {
  broadcast: {
    subject: string;
    body: string;
    preheader?: string;
    fromName?: string;
    fromEmail?: string;
    replyTo?: string;
    /** The block document, if this broadcast was designed. */
    design?: unknown;
  };
  contact: MergeContact;
  company?: MergeCompany;
  intelligence?: MergeIntelligence;
  /** Shown in the footer. Required by law in most of this database's markets. */
  senderName: string;
  senderAddress: string;
  senderLocation?: string;
  tracking?: TrackingConfig;
  /** Injected so "days since" fields are testable. */
  now?: Date;
};

export function composeMessage(input: ComposeInput): OutgoingMessage {
  const { broadcast } = input;

  const values = resolveFields({
    contact: input.contact,
    company: input.company,
    intelligence: input.intelligence,
    sender: {
      fromName: broadcast.fromName,
      fromEmail: broadcast.fromEmail,
      replyTo: broadcast.replyTo,
    },
    now: input.now,
  });

  const subject = fillTags(broadcast.subject, values);
  const preheader = broadcast.preheader ? fillTags(broadcast.preheader, values) : undefined;

  /* A design that will not parse is treated as no design at all: the text
     part still goes out and the recipient gets a readable letter. Refusing
     to send would turn one corrupt row into a stalled broadcast. */
  const document = asDocument(broadcast.design);

  if (!document) {
    return buildOutgoing({
      subject,
      preheader,
      body: fillTags(broadcast.body, values),
      senderName: input.senderName,
      senderAddress: input.senderAddress,
      senderLocation: input.senderLocation,
      tracking: input.tracking,
    });
  }

  const rendered = renderDocument(document, { values, tracking: input.tracking });

  return buildOutgoing({
    subject,
    preheader,
    /* The text part comes from the blocks, not from the stored `body`: the
       stored copy is regenerated on save and this one cannot be stale. */
    body: rendered.text,
    design: { content: rendered.content, styles: rendered.styles },
    pageBackground: document.theme.pageBackground,
    senderName: input.senderName,
    senderAddress: input.senderAddress,
    senderLocation: input.senderLocation,
    tracking: input.tracking,
  });
}
